import { describe, expect, it } from "vitest";
import {
  SCHEDULED_LOOP_ALWAYS_BLOCKED_TOOLS,
  SCHEDULED_LOOP_READ_ONLY_TOOLS,
  canAutoApproveScheduledTool,
} from "@/service/ScheduledAiToolPolicy";
import { SkillRegistry } from "@/config/skillsRegistry";
import {
  canHonorForwardSkipReview,
  resolveEmailOrganizationIntent,
} from "@/service/emailOrganization/EmailOrganizationIntentResolver";
import { evaluateOrganizationMutationGate } from "@/service/emailOrganization/EmailOrganizationSendGate";
import type { SkillDefinition } from "@/entityTypes/skillTypes";

/**
 * Email organization tool registration + scheduled hard-block coverage
 * (PRD FR-01, FR-16; design §7/§8.3). The mutating tools must never be
 * reachable from unattended scheduled loops — including full-access mode —
 * and the three external side effects must use request-scoped confirmation
 * so generic chat approval modes cannot auto-approve them.
 */

const MUTATING_TOOLS = ["send_email_forward", "move_email_to_trash", "restore_email"] as const;
const ALL_ORGANIZATION_TOOLS = [
  "list_email_folders",
  "create_email_forward_draft",
  "update_email_forward_draft",
  ...MUTATING_TOOLS,
  "get_email_operation",
  "cancel_email_operation",
] as const;

function fakeSkill(name: string): SkillDefinition {
  const registered = SkillRegistry.getSkill(name);
  if (!registered) throw new Error(`tool ${name} is not registered`);
  return registered;
}

describe("email organization tool registration (FR-01)", () => {
  it("registers all organization tools as built-ins", () => {
    for (const name of ALL_ORGANIZATION_TOOLS) {
      const skill = SkillRegistry.getSkill(name);
      expect(skill, name).toBeDefined();
      expect(skill?.source).toBe("built-in");
      expect(skill?.tier).toBe("main");
    }
  });

  it("marks external side effects with request-scoped confirmation policy", () => {
    for (const name of MUTATING_TOOLS) {
      const skill = SkillRegistry.getSkill(name);
      expect(skill?.confirmationPolicy, name).toBe("request_scoped_action");
    }
    // Draft/cancel tools are NOT request-scoped (they never send/move);
    // they still require confirmation but through the standard gate.
    for (const name of ["create_email_forward_draft", "update_email_forward_draft"] as const) {
      const skill = SkillRegistry.getSkill(name);
      expect(skill?.confirmationPolicy ?? "standard_permission", name).toBe(
        "standard_permission"
      );
    }
  });

  it("documents that tool arguments never carry authorization, while send_email_forward supports optional skip_review", () => {
    for (const name of MUTATING_TOOLS) {
      const skill = SkillRegistry.getSkill(name) as SkillDefinition;
      const parameterNames = Object.keys(
        (skill.parameters as { properties?: Record<string, unknown> }).properties ?? {}
      );
      for (const forbidden of ["approved", "force", "token", "authorization"]) {
        expect(parameterNames, `${name} argument ${forbidden}`).not.toContain(forbidden);
      }
      if (name === "send_email_forward") {
        expect(parameterNames).toContain("skip_review");
      } else {
        expect(parameterNames, `${name} argument skip_review`).not.toContain("skip_review");
      }
    }
  });

  it("honors forward skip_review for confirmations and auto-forward, but blocks negation and review-first requests", () => {
    expect(canHonorForwardSkipReview(resolveEmailOrganizationIntent("yes"))).toBe(true);
    expect(
      canHonorForwardSkipReview(
        resolveEmailOrganizationIntent("auto forward without review to a@b.com")
      )
    ).toBe(true);
    expect(
      resolveEmailOrganizationIntent("auto forward without review to a@b.com").mode
    ).toBe("send_now");
    expect(
      canHonorForwardSkipReview(resolveEmailOrganizationIntent("don't forward this email"))
    ).toBe(false);
    expect(
      canHonorForwardSkipReview(
        resolveEmailOrganizationIntent("show me first before forwarding")
      )
    ).toBe(false);
    expect(
      canHonorForwardSkipReview(resolveEmailOrganizationIntent("draft a forward only"))
    ).toBe(false);
    expect(
      canHonorForwardSkipReview(resolveEmailOrganizationIntent("how to forward an email?"))
    ).toBe(false);
  });

  it("evaluateOrganizationMutationGate honors skip_review=true and attaches draftId/revisionId when blocked", async () => {
    const allowed = await evaluateOrganizationMutationGate({
      toolName: "send_email_forward",
      rawArguments: { draft_id: 1, revision_id: 2, skip_review: true },
      rawUserText: "yes",
      conversationId: "v2-conv-1",
      resolvePayloadBinding: async () => false,
    });
    expect(allowed.allowed).toBe(true);

    const blocked = await evaluateOrganizationMutationGate({
      toolName: "send_email_forward",
      rawArguments: { draft_id: 1, revision_id: 2 },
      rawUserText: "please forward the email",
      conversationId: "v2-conv-1",
      resolvePayloadBinding: async () => false,
    });
    expect(blocked.allowed).toBe(false);
    if (!blocked.allowed) {
      expect(blocked.payload).toMatchObject({
        success: false,
        organizationGateBlocked: true,
        code: "review_required",
        draftId: 1,
        revisionId: 2,
      });
    }

    const negated = await evaluateOrganizationMutationGate({
      toolName: "send_email_forward",
      rawArguments: { draft_id: 1, revision_id: 2, skip_review: true },
      rawUserText: "don't forward this email yet",
      conversationId: "v2-conv-1",
      resolvePayloadBinding: async () => false,
    });
    expect(negated.allowed).toBe(false);
  });
});

describe("scheduled-loop hard block (FR-16)", () => {
  it("hard-blocks all mutating and drafting tools for scheduled loops", () => {
    for (const name of [
      ...MUTATING_TOOLS,
      "create_email_forward_draft",
      "update_email_forward_draft",
      "cancel_email_operation",
    ]) {
      expect(SCHEDULED_LOOP_ALWAYS_BLOCKED_TOOLS.has(name), name).toBe(true);
    }
  });

  it("keeps read-only organization tools out of the always-blocked set", () => {
    expect(SCHEDULED_LOOP_ALWAYS_BLOCKED_TOOLS.has("list_email_folders")).toBe(false);
    expect(SCHEDULED_LOOP_ALWAYS_BLOCKED_TOOLS.has("get_email_operation")).toBe(false);
    expect(SCHEDULED_LOOP_READ_ONLY_TOOLS.has("list_email_folders")).toBe(true);
    expect(SCHEDULED_LOOP_READ_ONLY_TOOLS.has("get_email_operation")).toBe(true);
  });

  it("classifies Stage C tools for scheduled loops (review T4)", () => {
    // search_emails is genuinely read-only → curated scheduled read-only tier.
    expect(SCHEDULED_LOOP_READ_ONLY_TOOLS.has("search_emails")).toBe(true);
    expect(SCHEDULED_LOOP_ALWAYS_BLOCKED_TOOLS.has("search_emails")).toBe(false);
    // prepare_email_selection writes local state → NOT read-only, NOT schedulable.
    expect(SCHEDULED_LOOP_READ_ONLY_TOOLS.has("prepare_email_selection")).toBe(false);
    const prepare = fakeSkill("prepare_email_selection");
    const prepareDecision = canAutoApproveScheduledTool({
      skill: prepare,
      taskPolicy: { allowedTools: ["prepare_email_selection"] } as never,
      toolName: "prepare_email_selection",
      approvalMode: "full_access",
    });
    expect(prepareDecision.allowed).toBe(false);
    expect(prepareDecision.riskLevel).toBe("blocked");
  });

  it("refuses mutating tools even under full_access approval mode", () => {
    for (const name of MUTATING_TOOLS) {
      const skill = fakeSkill(name);
      const decision = canAutoApproveScheduledTool({
        skill,
        taskPolicy: {
          allowedTools: [name],
          autoApproveTools: [name],
        } as never,
        toolName: name,
        approvalMode: "full_access",
      });
      expect(decision.allowed, name).toBe(false);
      expect(decision.riskLevel, name).toBe("blocked");
    }
  });

  it("refuses mutating tools with explicit task allowlists too", () => {
    for (const name of ["move_email_to_trash", "send_email_forward"] as const) {
      const skill = fakeSkill(name);
      const decision = canAutoApproveScheduledTool({
        skill,
        taskPolicy: {
          allowedTools: [name],
          autoApproveTools: [name],
        } as never,
        toolName: name,
        approvalMode: "approve_for_me",
      });
      expect(decision.allowed, name).toBe(false);
    }
  });
});
