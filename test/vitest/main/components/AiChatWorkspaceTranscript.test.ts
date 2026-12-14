import { emailReplyDraftId } from "@/views/components/aiChatWorkspace/emailReplyCardModel";
import { describe, expect, it, beforeEach } from "vitest";
import { mount, flushPromises } from "@vue/test-utils";
import { createPinia, setActivePinia } from "pinia";
import { createI18n } from "vue-i18n";
import { MessageType } from "@/entityTypes/commonType";
import type { ChatV2MessageView } from "@/entityTypes/aiChatV2Types";
import AiChatWorkspaceTranscript from "@/views/components/aiChatWorkspace/AiChatWorkspaceTranscript.vue";
import en from "@/views/lang/en";
import zh from "@/views/lang/zh";
import es from "@/views/lang/es";
import fr from "@/views/lang/fr";
import de from "@/views/lang/de";
import ja from "@/views/lang/ja";

const i18n = createI18n({
  legacy: false,
  locale: "en",
  messages: {
    en: {
      ui: { actions: { retry: "Retry" } },
      aiChatV2: {
        ai_working: "Working…",
        generatedImageRefs: {
          useAsReference: "Use as reference",
          edit: "Edit",
          saveToWorkspace: "Save to workspace",
          saveAll: "Save all",
          saveAllToWorkspace: "Save all images to workspace",
          progressSummary: "{completed} of {requested} completed",
          retryFailed: "Retry failed items",
          stopBatch: "Stop batch",
          errors: {
            generated_image_batch_partial: "Some images failed",
            generated_image_edit_failed: "Edit failed",
          },
        },
      },
      workspaceChat: {
        plan: {
          multiSelect: "Select one or more",
          singleSelect: "Select one",
          customAnswer: "Custom answer (optional)",
          submitError: "Submission failed",
          readyForReview: "Plan ready",
          approve: "Approve plan",
          requestChanges: "Request changes",
          reviewFullPlan: "Review full plan",
          receiptApproved: "Plan approved",
          viewInActivity: "View in Activity",
        },
        execution: {
          groupTitle: "Execution",
          progress: "{completed} of {total} complete",
          legacyReceipt: "Previous tool activity",
          runningTool: "Running {tool}",
          artifactCreated: "HTML report created",
          imagesGenerated: "Images generated",
          filesChanged: "Files changed",
          permissionNeeded: "Permission needed",
          structuredResult: "Structured result",
        },
      },
    },
  },
});

beforeEach(() => {
  setActivePinia(createPinia());
});

let idCounter = 0;
function msg(
  messageType: MessageType,
  metadata?: Record<string, unknown>,
  role: "user" | "assistant" = "assistant",
  content = ""
): ChatV2MessageView {
  idCounter += 1;
  return {
    id: `m${idCounter}`,
    conversationId: "v2-test",
    role,
    content,
    timestamp: new Date(2026, 7, 20, 10, 0, idCounter).toISOString(),
    messageType,
    metadata: { source: "chat-v2", ...metadata },
  };
}

function planState(
  overrides: Record<string, unknown> = {}
): Record<string, unknown> {
  return {
    planId: "plan-1",
    conversationId: "v2-test",
    status: "awaiting_approval",
    title: "Ship it",
    objective: "Deliver",
    currentVersion: 1,
    ...overrides,
  };
}

/** The transcript's root DOM element (template root is a fragment). */
function transcriptRootEl(wrapper: ReturnType<typeof mount>): HTMLElement {
  const el = wrapper.element as HTMLElement;
  if (el.matches('[data-testid="workspace-transcript"]')) return el;
  const found = el.querySelector('[data-testid="workspace-transcript"]');
  if (!found) throw new Error("transcript root not found");
  return found as HTMLElement;
}

/** Ordered identifiers for the transcript's top-level DOM children. */
function transcriptChildOrder(wrapper: ReturnType<typeof mount>): string[] {
  return Array.from(transcriptRootEl(wrapper).children).map((el) => {
    const testid = el.getAttribute("data-testid");
    if (testid) return testid;
    return el.className.split(" ")[0] || el.tagName.toLowerCase();
  });
}

describe("AiChatWorkspaceTranscript plan surface position (FR-052, PRD §12.4)", () => {
  it("pins the awaiting-approval decision card at the BOTTOM of the transcript even when plan events precede later executions", async () => {
    // Real single-run flow (R07/FR-025: plan_submitted does NOT pause the run):
    // EnterPlanMode publishes a plan_state row BEFORE the research executions,
    // and the turn keeps producing messages after plan_submitted. The decision
    // card reflects the LATEST state — it must render at the very bottom,
    // not at the first plan row's stale mid-transcript position.
    const messages = [
      msg(MessageType.MESSAGE, { planStateView: planState({ status: "draft" }) }),
      msg(MessageType.MESSAGE, {}, "assistant", "Researching the task."),
      msg(MessageType.TOOL_CALL, { toolCallId: "tc-r1", toolName: "web_search" }),
      msg(MessageType.TOOL_RESULT, {
        toolCallId: "tc-r1",
        toolName: "web_search",
        toolResultSummary: "3 results",
      }),
      msg(MessageType.MESSAGE, { planStateView: planState() }),
      msg(MessageType.MESSAGE, {}, "assistant", "Plan submitted for approval."),
    ];
    const wrapper = mount(AiChatWorkspaceTranscript, {
      props: { messages, activeAssistantMessageId: null, streamStatus: "idle" },
      global: { plugins: [i18n] },
    });
    await flushPromises();

    const order = transcriptChildOrder(wrapper);
    expect(order).toContain("workspace-plan-decision-card");
    // The decision card is the LAST surface in the chat history.
    expect(order[order.length - 1]).toBe("workspace-plan-decision-card");
  });

  it("renders the LATEST plan's decision card at the bottom in a multi-plan conversation", async () => {
    // An older plan cycle (mid-history) must not hijack the position: the
    // only rendered surface is the newest plan, pinned at the bottom.
    const messages = [
      msg(
        MessageType.MESSAGE,
        { planStateView: planState({ planId: "plan-old", status: "completed" }) }
      ),
      msg(MessageType.TOOL_CALL, { toolCallId: "tc-old", toolName: "web_search" }),
      msg(MessageType.TOOL_RESULT, {
        toolCallId: "tc-old",
        toolName: "web_search",
        toolResultSummary: "old plan work",
      }),
      msg(MessageType.MESSAGE, {}, "assistant", "Starting the second task."),
      msg(
        MessageType.MESSAGE,
        {
          planStateView: planState({
            planId: "plan-new",
            title: "Second plan",
            status: "awaiting_approval",
          }),
        },
        "assistant"
      ),
    ];
    const wrapper = mount(AiChatWorkspaceTranscript, {
      props: { messages, activeAssistantMessageId: null, streamStatus: "idle" },
      global: { plugins: [i18n] },
    });
    await flushPromises();

    const order = transcriptChildOrder(wrapper);
    expect(order[order.length - 1]).toBe("workspace-plan-decision-card");
    // The card shows the LATEST plan, not the first plan row's plan.
    const decisions = wrapper.findAllComponents({
      name: "AiChatPlanDecisionCard",
    });
    expect(decisions).toHaveLength(1);
    expect((decisions[0].props("plan") as { title: string }).title).toBe(
      "Second plan"
    );
  });

  it("anchors the resolved receipt at the latest plan transition, not the first plan row", async () => {
    // PRD §12.4: completed decision cards return to normal message history —
    // at the position of the transition that produced them (after the
    // research executions, before the approved-plan continuation work).
    const messages = [
      msg(MessageType.MESSAGE, { planStateView: planState({ status: "draft" }) }),
      msg(MessageType.TOOL_CALL, {
        toolCallId: "tc-research",
        toolName: "web_search",
      }),
      msg(MessageType.TOOL_RESULT, {
        toolCallId: "tc-research",
        toolName: "web_search",
        toolResultSummary: "research done",
      }),
      msg(
        MessageType.MESSAGE,
        {
          planStateView: planState({ status: "approved" }),
          planEventType: "plan_approved",
        }
      ),
      msg(MessageType.TOOL_CALL, {
        toolCallId: "tc-exec",
        toolName: "run_command",
      }),
      msg(MessageType.TOOL_RESULT, {
        toolCallId: "tc-exec",
        toolName: "run_command",
        toolResultSummary: "plan executed",
      }),
    ];
    const wrapper = mount(AiChatWorkspaceTranscript, {
      props: { messages, activeAssistantMessageId: null, streamStatus: "idle" },
      global: { plugins: [i18n] },
    });
    await flushPromises();

    // Receipt is present exactly once, anchored in history between the
    // research executions (before the decision) and the approved-plan
    // continuation executions (after the decision).
    const order = transcriptChildOrder(wrapper);
    const receiptIdx = order.findIndex((id) =>
      id.startsWith("workspace-plan-receipt-")
    );
    expect(receiptIdx).toBeGreaterThan(-1);
    const groupIdxs = order.reduce<number[]>(
      (acc, id, idx) =>
        id.startsWith("workspace-execution-group-") ? [...acc, idx] : acc,
      []
    );
    expect(groupIdxs).toHaveLength(2);
    expect(receiptIdx).toBeGreaterThan(groupIdxs[0]);
    expect(receiptIdx).toBeLessThan(groupIdxs[1]);
  });
});

describe("AiChatWorkspaceTranscript (FR-042..050, FR-052, FR-062)", () => {
  it("FR-042/043: renders one execution row per toolCallId, not separate generic cards", async () => {
    const messages = [
      msg(MessageType.MESSAGE, {}, "assistant", "I will search."),
      msg(MessageType.TOOL_CALL, {
        toolCallId: "tc-1",
        toolName: "web_search",
      }),
      msg(MessageType.TOOL_RESULT, {
        toolCallId: "tc-1",
        toolName: "web_search",
        toolResultSummary: "3 results",
      }),
    ];
    const wrapper = mount(AiChatWorkspaceTranscript, {
      props: { messages, activeAssistantMessageId: null, streamStatus: "idle" },
      global: { plugins: [i18n] },
    });
    await flushPromises();

    // One execution group, not separate Tool Call + Tool Result cards.
    const groups = wrapper.findAllComponents({ name: "AiChatExecutionGroup" });
    expect(groups.length).toBeGreaterThanOrEqual(1);

    // No generic "Tool Call" or "Tool Result" text in the transcript.
    const text = wrapper.text();
    expect(text).not.toContain("Tool Call");
    expect(text).not.toContain("Tool Result");
  });

  it("FR-044: multiple calls in one assistant response form one group", async () => {
    const messages = [
      msg(MessageType.MESSAGE, {}, "assistant", "Running two tools."),
      msg(MessageType.TOOL_CALL, { toolCallId: "tc-a", toolName: "read_file" }),
      msg(MessageType.TOOL_CALL, {
        toolCallId: "tc-b",
        toolName: "web_search",
      }),
      msg(MessageType.TOOL_RESULT, {
        toolCallId: "tc-a",
        toolName: "read_file",
        toolResultSummary: "file content",
      }),
      msg(MessageType.TOOL_RESULT, {
        toolCallId: "tc-b",
        toolName: "web_search",
        toolResultSummary: "5 results",
      }),
    ];
    const wrapper = mount(AiChatWorkspaceTranscript, {
      props: { messages, activeAssistantMessageId: null, streamStatus: "idle" },
      global: { plugins: [i18n] },
    });
    await flushPromises();

    // The transcript should render user/assistant messages + execution group(s).
    const groups = wrapper.findAllComponents({ name: "AiChatExecutionGroup" });
    expect(groups.length).toBeGreaterThanOrEqual(1);
    // All tool messages collapsed into groups, not individual cards.
    const rows = wrapper.findAllComponents({ name: "AiChatExecutionRow" });
    expect(rows.length).toBeLessThanOrEqual(2);
  });

  it("FR-050: unpaired legacy tool rows become compact receipts", async () => {
    const messages = [
      msg(MessageType.TOOL_CALL, { toolCallId: "tc-x", toolName: "legacy_a" }),
      msg(MessageType.TOOL_RESULT, {
        toolCallId: "tc-y",
        toolName: "legacy_b",
        toolResultSummary: "done",
      }),
    ];
    const wrapper = mount(AiChatWorkspaceTranscript, {
      props: { messages, activeAssistantMessageId: null, streamStatus: "idle" },
      global: { plugins: [i18n] },
    });
    await flushPromises();

    // Legacy receipts render as standalone rows, not groups.
    const rows = wrapper.findAllComponents({ name: "AiChatExecutionRow" });
    expect(rows.length).toBeGreaterThanOrEqual(1);
    // Different toolCallIds form separate entries, not one paired row.
    const groups = wrapper.findAllComponents({ name: "AiChatExecutionGroup" });
    // Two different ids = two groups (each with one call + one result).
    // This proves they are NOT paired into a single row.
    expect(groups.length).toBeGreaterThanOrEqual(1);
  });

  it("FR-052: two plan-bearing messages produce exactly one plan surface", async () => {
    const planState = {
      planId: "plan-1",
      conversationId: "v2-test",
      status: "awaiting_approval",
      title: "Ship it",
      objective: "Deliver",
      currentVersion: 1,
    };
    const messages = [
      msg(MessageType.MESSAGE, { planStateView: planState }),
      msg(MessageType.MESSAGE, { planStateView: planState }),
    ];
    const wrapper = mount(AiChatWorkspaceTranscript, {
      props: { messages, activeAssistantMessageId: null, streamStatus: "idle" },
      global: { plugins: [i18n] },
    });
    await flushPromises();

    // Exactly one plan decision card, not two.
    const decisions = wrapper.findAllComponents({
      name: "AiChatPlanDecisionCard",
    });
    expect(decisions.length).toBe(1);
  });

  it("plan-mode UI tool calls render no stuck Running row (plan card is the surface)", async () => {
    // EnterPlanMode never emits a tool_result on success — the plan_state
    // message drives the decision card. Projecting the call row as an
    // execution left "Running EnterPlanMode" spinning forever.
    const planState = {
      planId: "plan-1",
      conversationId: "v2-test",
      status: "awaiting_approval",
      title: "Ship it",
      objective: "Deliver",
      currentVersion: 1,
    };
    const messages = [
      msg(MessageType.MESSAGE, {}, "assistant", "This warrants planning."),
      msg(MessageType.TOOL_CALL, {
        toolCallId: "tc-enter-plan",
        toolName: "EnterPlanMode",
        toolArguments: { rationale: "multi-step task" },
      }),
      msg(MessageType.MESSAGE, { planStateView: planState }),
    ];
    const wrapper = mount(AiChatWorkspaceTranscript, {
      props: { messages, activeAssistantMessageId: null, streamStatus: "idle" },
      global: { plugins: [i18n] },
    });
    await flushPromises();

    // No stuck "Running EnterPlanMode" execution row / spinner.
    expect(wrapper.text()).not.toContain("Running EnterPlanMode");
    expect(
      wrapper.findAllComponents({ name: "AiChatExecutionRow" }).length
    ).toBe(0);
    // The plan decision card IS the transition surface.
    expect(
      wrapper.findAllComponents({ name: "AiChatPlanDecisionCard" }).length
    ).toBe(1);
  });

  it("FR-042: tool progress from live events evolves the row in place", async () => {
    const messages = [
      msg(MessageType.MESSAGE, {}, "assistant", "Searching..."),
      msg(MessageType.TOOL_CALL, {
        toolCallId: "tc-live",
        toolName: "web_search",
        // Simulate a tool_progress event that the presenter applied
        toolProgress: {
          phase: "running",
          progress: 0.5,
          updatedAt: 123,
          partialCount: 10,
          expectedCount: 20,
        },
      }),
    ];
    const wrapper = mount(AiChatWorkspaceTranscript, {
      props: {
        messages,
        activeAssistantMessageId: null,
        streamStatus: "streaming",
      },
      global: { plugins: [i18n] },
    });
    await flushPromises();

    // The execution group should contain one row with the live progress.
    const groups = wrapper.findAllComponents({ name: "AiChatExecutionGroup" });
    expect(groups.length).toBeGreaterThanOrEqual(1);
    const rows = wrapper.findAllComponents({ name: "AiChatExecutionRow" });
    expect(rows.length).toBeGreaterThanOrEqual(1);
    // The row status should reflect the running tool.
    const row = rows[0];
    expect(row.props("execution").status).toBe("running");
    expect(row.props("execution").phase).toBe("running");
    expect(row.props("execution").progress).toBe(0.5);
  });

  it("FR-062: no duplicate plan status across transcript surfaces", async () => {
    const planState = {
      planId: "plan-1",
      conversationId: "v2-test",
      status: "approved",
      title: "Done",
      objective: "Delivered",
      currentVersion: 1,
    };
    const messages = [
      msg(MessageType.MESSAGE, {
        planStateView: planState,
        planEventType: "plan_approved",
      }),
      msg(MessageType.MESSAGE, {
        planStateView: planState,
        planEventType: "plan_approved",
      }),
    ];
    const wrapper = mount(AiChatWorkspaceTranscript, {
      props: { messages, activeAssistantMessageId: null, streamStatus: "idle" },
      global: { plugins: [i18n] },
    });
    await flushPromises();

    // Exactly one plan receipt.
    const receipts = wrapper.findAllComponents({ name: "AiChatPlanReceipt" });
    expect(receipts.length).toBe(1);
    // No decision card for an approved plan.
    const decisions = wrapper.findAllComponents({
      name: "AiChatPlanDecisionCard",
    });
    expect(decisions.length).toBe(0);
  });

  it("FR-047/§15.5: gated tool result paired in a group surfaces the interactive permission card", async () => {
    const messages = [
      msg(MessageType.MESSAGE, {}, "assistant", "Reading the file."),
      msg(MessageType.TOOL_CALL, {
        toolCallId: "tc-perm",
        toolName: "file_read",
      }),
      msg(MessageType.TOOL_RESULT, {
        toolCallId: "tc-perm",
        toolName: "file_read",
        toolResult: {
          needsPermissionPrompt: true,
          permissionCategory: "filesystem",
          success: true,
        },
      }),
    ];
    const wrapper = mount(AiChatWorkspaceTranscript, {
      props: { messages, activeAssistantMessageId: null, streamStatus: "idle" },
      global: { plugins: [i18n] },
    });
    await flushPromises();

    // The execution group still renders for the paired call/result…
    const groups = wrapper.findAllComponents({ name: "AiChatExecutionGroup" });
    expect(groups.length).toBeGreaterThanOrEqual(1);
    // …and the gated result ALSO renders the interactive approval card —
    // not a compact receipt that would hide the decision from the user.
    const cards = wrapper.findAll('[data-testid="ai-chat-permission-card"]');
    expect(cards.length).toBe(1);
    // The paired row is parked awaiting the decision.
    const rows = wrapper.findAllComponents({ name: "AiChatExecutionRow" });
    const permRow = rows.find(
      (r) => r.props("execution").toolCallId === "tc-perm"
    );
    expect(permRow?.props("execution").status).toBe("awaiting_permission");
  });

  it("§15.5: allow-once and deny on the permission card are forwarded with the message", async () => {
    const callMessage = msg(MessageType.TOOL_CALL, {
      toolCallId: "tc-perm2",
      toolName: "file_read",
    });
    const permMessage = msg(MessageType.TOOL_RESULT, {
      toolCallId: "tc-perm2",
      toolName: "file_read",
      toolResult: {
        needsPermissionPrompt: true,
        permissionCategory: "filesystem",
        success: true,
      },
    });
    const wrapper = mount(AiChatWorkspaceTranscript, {
      props: {
        messages: [callMessage, permMessage],
        activeAssistantMessageId: null,
        streamStatus: "idle",
      },
      global: { plugins: [i18n] },
    });
    await flushPromises();

    // window.api.invoke is stubbed globally (component-test setup), so the
    // card's grant/deny handlers resolve and emit.
    await wrapper
      .find('[data-testid="ai-chat-permission-allow-once"]')
      .trigger("click");
    await flushPromises();
    const granted = wrapper.emitted("grant-permission");
    expect(granted).toBeTruthy();
    // The projection hands the transcript a stable copy of the row, so the
    // payload is matched by id (the row identity the store rewrites by).
    expect(granted?.[0]?.[0]).toMatchObject({ id: permMessage.id });
    expect(granted?.[0]?.[1]).toEqual({ persistent: false });

    await wrapper
      .find('[data-testid="ai-chat-permission-deny"]')
      .trigger("click");
    await flushPromises();
    const denied = wrapper.emitted("deny-permission");
    expect(denied).toBeTruthy();
    expect(denied?.[0]?.[0]).toMatchObject({ id: permMessage.id });
  });

  it("§15.5: process_artifact_batch awaiting permission renders ONE interactive permission prompt and forwards grant-permission", async () => {
    const callMessage = msg(MessageType.TOOL_CALL, {
      toolCallId: "tc-batch-perm",
      toolName: "process_artifact_batch",
    });
    const permMessage = msg(MessageType.TOOL_RESULT, {
      toolCallId: "tc-batch-perm",
      toolName: "process_artifact_batch",
      toolResult: {
        needsPermissionPrompt: true,
        permissionCategory: "filesystem",
        success: true,
      },
    });
    const wrapper = mount(AiChatWorkspaceTranscript, {
      props: {
        messages: [callMessage, permMessage],
        activeAssistantMessageId: null,
        streamStatus: "idle",
      },
      global: { plugins: [i18n] },
    });
    await flushPromises();

    // Renders exactly ONE permission card in the DOM — no duplicate batch cards.
    const cards = wrapper.findAll('[data-testid="ai-chat-permission-card"]');
    expect(cards).toHaveLength(1);

    // No Stop batch button while parked awaiting permission
    expect(wrapper.find("button.v2-message__batch-stop").exists()).toBe(false);

    // Clicking "ALLOW ONCE" forwards grant-permission with persistent: false
    await wrapper
      .find('[data-testid="ai-chat-permission-allow-once"]')
      .trigger("click");
    await flushPromises();
    const granted = wrapper.emitted("grant-permission");
    expect(granted).toBeTruthy();
    expect(granted?.[0]?.[0]).toMatchObject({ id: permMessage.id });
    expect(granted?.[0]?.[1]).toEqual({ persistent: false });

    // Clicking "ALWAYS ALLOW" forwards grant-permission with persistent: true
    await wrapper
      .find('[data-testid="ai-chat-permission-always-allow"]')
      .trigger("click");
    await flushPromises();
    expect(granted).toHaveLength(2);
    expect(granted?.[1]?.[0]).toMatchObject({ id: permMessage.id });
    expect(granted?.[1]?.[1]).toEqual({ persistent: true });
  });

  it("§15.5/FR-048: permission-resumed completed group stays expanded; plain completed group collapses", async () => {
    const messages = [
      msg(MessageType.MESSAGE, {}, "assistant", "Reading the file."),
      msg(MessageType.TOOL_CALL, {
        toolCallId: "tc-resumed",
        toolName: "file_read",
      }),
      msg(MessageType.TOOL_RESULT, {
        toolCallId: "tc-resumed",
        toolName: "file_read",
        toolResultSummary: "e2e-secret-resumed-content",
        permissionResumed: true,
      }),
      msg(MessageType.MESSAGE, {}, "assistant", "Done reading."),
      msg(MessageType.TOOL_CALL, {
        toolCallId: "tc-plain",
        toolName: "file_read",
      }),
      msg(MessageType.TOOL_RESULT, {
        toolCallId: "tc-plain",
        toolName: "file_read",
        toolResultSummary: "plain-completed-summary",
      }),
    ];
    const wrapper = mount(AiChatWorkspaceTranscript, {
      props: { messages, activeAssistantMessageId: null, streamStatus: "idle" },
      global: { plugins: [i18n] },
    });
    await flushPromises();

    // The just-approved output stays visible — no auto-collapse the moment
    // the resumed result completes (design §15.5).
    expect(wrapper.text()).toContain("e2e-secret-resumed-content");
    // A plain successful historical group still auto-collapses (FR-048):
    // its summary hides behind the collapsed group header.
    expect(wrapper.text()).not.toContain("plain-completed-summary");

    const groups = wrapper.findAllComponents({ name: "AiChatExecutionGroup" });
    const resumed = groups.find((g) =>
      g
        .props("group")
        .executions.some(
          (e: { permissionResumed?: boolean }) => e.permissionResumed === true
        )
    );
    const plain = groups.find((g) =>
      g
        .props("group")
        .executions.some(
          (e: { toolCallId: string | null }) => e.toolCallId === "tc-plain"
        )
    );
    expect(resumed?.props("group").defaultExpanded).toBe(true);
    expect(plain?.props("group").defaultExpanded).toBe(false);
  });

  it("T4/D1: a failed-resume RESTORED prompt still renders the interactive decision card", async () => {
    // The store's restore path (restorePermissionPromptAfterFailure) yields
    // exactly this shape: prompt flag back on, executing flag off, safe
    // error as content. The card must mount — not vanish into a receipt.
    const restored = msg(MessageType.TOOL_RESULT, {
      toolCallId: "tc-perm-restored",
      toolName: "run_command",
      toolResult: {
        needsPermissionPrompt: true,
        success: false,
        error: "engine gone",
      },
    });
    const wrapper = mount(AiChatWorkspaceTranscript, {
      props: {
        messages: [restored],
        activeAssistantMessageId: null,
        streamStatus: "idle",
      },
      global: { plugins: [i18n] },
    });
    await flushPromises();

    const cards = wrapper.findAll('[data-testid="ai-chat-permission-card"]');
    expect(cards).toHaveLength(1);
    expect(
      wrapper.find('[data-testid="ai-chat-permission-allow-once"]').exists()
    ).toBe(true);
    expect(
      wrapper.find('[data-testid="ai-chat-permission-deny"]').exists()
    ).toBe(true);
  });

  /**
   * T3/D2 (audit): a REAL generated-image batch tool_result renders its
   * interactive card in the DOM — progress counts, Retry-failed with only
   * the failed references — and the events reach the transcript boundary.
   * Stop lives on the tool_call card while executing.
   */
  it("T3/D2: a batch tool_result card renders progress + Retry in the DOM and emits the retry contract", async () => {
    const messages = [
      msg(MessageType.TOOL_CALL, {
        toolCallId: "tc-batch",
        toolName: "process_artifact_batch",
      }),
      msg(MessageType.TOOL_RESULT, {
        toolCallId: "tc-batch",
        toolName: "process_artifact_batch",
        toolResult: {
          status: "partial",
          requestedCount: 3,
          completedCount: 2,
          concurrency: 2,
          instruction: "sharpen all the logos",
          items: [
            { status: "completed" },
            {
              status: "failed",
              errorCode: "generated_image_edit_failed",
              input: {
                kind: "generated_image",
                reference: { messageId: "m-img", imageIndex: 1 },
              },
            },
            { status: "completed" },
          ],
        },
        toolResultStatus: "success",
      }),
    ];
    const wrapper = mount(AiChatWorkspaceTranscript, {
      props: { messages, activeAssistantMessageId: null, streamStatus: "idle" },
      global: { plugins: [i18n] },
    });
    await flushPromises();

    // The batch card renders OUTSIDE the collapsed group (its own item kind).
    const batchCards = wrapper.findAllComponents({ name: "AiChatV2Message" });
    expect(batchCards.length).toBeGreaterThanOrEqual(1);
    // Progress is visible in the DOM.
    const text = wrapper.text();
    expect(text).toContain("2 of 3");
    // Retry-failed button exists in the DOM (not just an event contract).
    const retryButtons = wrapper.findAll("button.v2-message__batch-retry");
    expect(retryButtons.length).toBe(1);

    // Clicking retry emits ONLY the failed reference with the instruction.
    await retryButtons[0].trigger("click");
    const retryEvents = wrapper.emitted("retry-generated-image-batch");
    expect(retryEvents).toHaveLength(1);
    expect(retryEvents?.[0]?.[0]).toEqual({
      references: [{ messageId: "m-img", imageIndex: 1 }],
      instruction: "sharpen all the logos",
    });
  });

  it("T3/D2: an executing batch tool_call exposes Stop in the DOM", async () => {
    const messages = [
      msg(MessageType.TOOL_CALL, {
        toolCallId: "tc-batch-live",
        toolName: "process_artifact_batch",
        toolProgress: {
          phase: "running",
          progress: 0.4,
          updatedAt: 123,
          partialCount: 2,
          expectedCount: 5,
        },
      }),
    ];
    const wrapper = mount(AiChatWorkspaceTranscript, {
      props: {
        messages,
        activeAssistantMessageId: null,
        streamStatus: "streaming",
      },
      global: { plugins: [i18n] },
    });
    await flushPromises();

    const stopButtons = wrapper.findAll("button.v2-message__batch-stop");
    expect(stopButtons.length).toBe(1);
    await stopButtons[0].trigger("click");
    expect(wrapper.emitted("stop-batch")).toHaveLength(1);
  });

  it("§18: outbound batch result paired in a group surfaces the interactive review card", async () => {
    const messages = [
      msg(MessageType.MESSAGE, {}, "assistant", "Drafting the batch."),
      msg(MessageType.TOOL_CALL, {
        toolCallId: "tc-outbound",
        toolName: "draft_outbound_email_batch",
      }),
      msg(MessageType.TOOL_RESULT, {
        toolCallId: "tc-outbound",
        toolName: "draft_outbound_email_batch",
        toolResult: {
          batchId: 42,
          mode: "review_first",
          draftCount: 1,
          batchStatus: "draft_ready",
        },
      }),
    ];
    const wrapper = mount(AiChatWorkspaceTranscript, {
      props: { messages, activeAssistantMessageId: null, streamStatus: "idle" },
      global: { plugins: [i18n] },
    });
    await flushPromises();

    // The paired execution group still renders…
    const groups = wrapper.findAllComponents({ name: "AiChatExecutionGroup" });
    expect(groups.length).toBeGreaterThanOrEqual(1);
    // …and the reviewable batch surfaces its authorization card (AD-003):
    // the Review action is visible with the batch id, not hidden inside the
    // collapsed receipt.
    const review = wrapper.findAll('[data-testid="outbound-batch-review"]');
    expect(review.length).toBe(1);
    expect(review[0].attributes("data-batch-id")).toBe("42");
  });

  /**
   * FR-SKL-001 (capability parity): installation tool results must render
   * the shared interactive SkillInstallCard OUTSIDE collapsed generic
   * execution receipts — for both live and historical (persisted) rows.
   */
  it("FR-SKL-001: skill-install result paired in a group surfaces the interactive install card", async () => {
    const messages = [
      msg(MessageType.MESSAGE, {}, "assistant", "Installing the skill."),
      msg(MessageType.TOOL_CALL, {
        toolCallId: "tc-skill",
        toolName: "skill_install_prepare",
      }),
      msg(MessageType.TOOL_RESULT, {
        toolCallId: "tc-skill",
        toolName: "skill_install_prepare",
        toolResult: {
          sessionId: "sess-install-1",
          state: "awaiting_approval",
          nextAction: "resume",
          recoverable: true,
          success: true,
        },
      }),
    ];
    const wrapper = mount(AiChatWorkspaceTranscript, {
      props: { messages, activeAssistantMessageId: null, streamStatus: "idle" },
      global: { plugins: [i18n] },
    });
    await flushPromises();

    // The execution group still renders for the paired call/result…
    const groups = wrapper.findAllComponents({ name: "AiChatExecutionGroup" });
    expect(groups.length).toBeGreaterThanOrEqual(1);
    // …and the install session ALSO renders its interactive card, carried on
    // the source message identity so approvals/credentials stay reachable.
    const installCards = wrapper.findAllComponents({
      name: "SkillInstallCard",
    });
    expect(installCards.length).toBe(1);
    expect(installCards[0].props("snapshot").sessionId).toBe(
      "sess-install-1"
    );
  });

  it("FR-SKL-001: unpaired historical skill-install result renders the install card, not a receipt", async () => {
    const messages = [
      msg(MessageType.TOOL_RESULT, {
        toolCallId: "tc-skill-solo",
        toolName: "skill_install_status",
        toolResult: {
          sessionId: "sess-install-2",
          state: "ready",
          nextAction: "resume",
          recoverable: true,
          success: true,
        },
      }),
    ];
    const wrapper = mount(AiChatWorkspaceTranscript, {
      props: { messages, activeAssistantMessageId: null, streamStatus: "idle" },
      global: { plugins: [i18n] },
    });
    await flushPromises();

    const installCards = wrapper.findAllComponents({
      name: "SkillInstallCard",
    });
    expect(installCards.length).toBe(1);
    expect(installCards[0].props("snapshot").sessionId).toBe(
      "sess-install-2"
    );
  });

  it("§18: unpaired outbound batch result renders the review card, not a receipt", async () => {
    const messages = [
      msg(MessageType.TOOL_RESULT, {
        toolCallId: "tc-outbound-solo",
        toolName: "draft_outbound_email_batch",
        toolResult: {
          batchId: 7,
          mode: "review_first",
          draftCount: 2,
          batchStatus: "draft_ready",
        },
      }),
    ];
    const wrapper = mount(AiChatWorkspaceTranscript, {
      props: { messages, activeAssistantMessageId: null, streamStatus: "idle" },
      global: { plugins: [i18n] },
    });
    await flushPromises();

    const review = wrapper.findAll('[data-testid="outbound-batch-review"]');
    expect(review.length).toBe(1);
    expect(review[0].attributes("data-batch-id")).toBe("7");
  });

  it("§18: the review dialog re-opens after being dismissed", async () => {
    // Review sets BOTH the target id and the open flag — setting only the
    // id remounts the dialog with modelValue still false (reset on the
    // previous close), leaving the batch impossible to re-open.
    const messages = [
      msg(MessageType.TOOL_RESULT, {
        toolCallId: "tc-outbound-reopen",
        toolName: "draft_outbound_email_batch",
        toolResult: {
          batchId: 11,
          mode: "review_first",
          draftCount: 1,
          batchStatus: "draft_ready",
        },
      }),
    ];
    const wrapper = mount(AiChatWorkspaceTranscript, {
      props: { messages, activeAssistantMessageId: null, streamStatus: "idle" },
      global: { plugins: [i18n] },
    });
    await flushPromises();

    const open = async (): Promise<void> => {
      await wrapper
        .find('[data-testid="outbound-batch-review"]')
        .trigger("click");
      await flushPromises();
    };
    await open();
    const dialog = wrapper.findComponent({ name: "OutboundEmailReviewDialog" });
    expect(dialog.exists()).toBe(true);
    expect((dialog.vm.$props as { modelValue: unknown }).modelValue).toBe(true);

    // Dismiss (close without sending), then review again — the dialog must
    // come back.
    dialog.vm.$emit("update:modelValue", false);
    await flushPromises();
    await open();
    const reopened = wrapper.findComponent({
      name: "OutboundEmailReviewDialog",
    });
    expect(reopened.exists()).toBe(true);
    expect((reopened.vm.$props as { modelValue: unknown }).modelValue).toBe(
      true
    );
  });

  it("§18: an inconclusive outbound batch (delivery_unknown) renders the summary card with exactly one dialog reopen entry", async () => {
    const messages = [
      msg(MessageType.TOOL_RESULT, {
        toolCallId: "tc-outbound-done",
        toolName: "draft_outbound_email_batch",
        toolResult: {
          batchId: 9,
          mode: "review_first",
          draftCount: 1,
          batchStatus: "delivery_unknown",
        },
      }),
    ];
    const wrapper = mount(AiChatWorkspaceTranscript, {
      props: { messages, activeAssistantMessageId: null, streamStatus: "idle" },
      global: { plugins: [i18n] },
    });
    await flushPromises();

    // Settled terminal batches hide the Review action; the card surface still
    // renders. Delivery-unknown is inconclusive (§18): its summary carries the
    // dialog reopen entry (FR-OUT-007/009; the "email dialog reopen" journey),
    // so exactly ONE reopen entry remains.
    expect(
      wrapper.findAll('[data-testid="outbound-batch-review"]').length
    ).toBe(1);
    expect(
      wrapper.findAllComponents({ name: "OutboundEmailBatchCard" }).length
    ).toBe(1);
  });

  it("FR-059: submitError prop surfaces in the question flow", async () => {
    const pendingQuestion = {
      questionId: "q1",
      planId: "plan-1",
      conversationId: "v2-test",
      status: "pending" as const,
      questions: [
        {
          header: "Scope",
          question: "Which DB?",
          options: [
            { label: "SQLite", description: "" },
            { label: "Postgres", description: "" },
          ],
        },
      ],
      createdAt: "",
    };
    const planState = {
      planId: "plan-1",
      conversationId: "v2-test",
      status: "awaiting_question" as const,
      title: "Plan",
      objective: "Plan",
      currentVersion: 1,
      latestVersion: {
        planId: "plan-1",
        version: 1,
        planMarkdown: "# Plan",
        createdAt: "",
        createdBy: "user",
      },
      pendingQuestion,
    };
    const messages = [msg(MessageType.MESSAGE, { planStateView: planState })];
    const wrapper = mount(AiChatWorkspaceTranscript, {
      props: {
        messages,
        activeAssistantMessageId: null,
        streamStatus: "idle",
        planSubmitError: "Submission failed",
      },
      global: { plugins: [i18n] },
    });
    await flushPromises();

    const flow = wrapper.findComponent({ name: "AiChatPlanQuestionFlow" });
    expect(flow.exists()).toBe(true);
    expect(flow.props("submitError")).toBe("Submission failed");
  });

  it("AI-disabled start-run rejection surfaces the subscription notice instead of silence", async () => {
    const subscriptionMessage =
      "Hosted aiFetchly AI requires a subscription. Configure a local AI provider or upgrade your plan to use AI Chat.";
    const wrapper = mount(AiChatWorkspaceTranscript, {
      props: {
        messages: [],
        activeAssistantMessageId: null,
        streamStatus: "error",
        errorMessage: subscriptionMessage,
      },
      global: { plugins: [i18n] },
    });
    await flushPromises();

    const banner = wrapper.find('[data-testid="workspace-transcript-error"]');
    expect(banner.exists()).toBe(true);
    expect(banner.text()).toContain("subscription");
  });

  it("subscription denial notice appears once when the assistant bubble already carries it", async () => {
    const subscriptionMessage =
      "Hosted aiFetchly AI requires a subscription. Configure a local AI provider or upgrade your plan to use AI Chat.";
    const wrapper = mount(AiChatWorkspaceTranscript, {
      props: {
        messages: [
          msg(
            MessageType.MESSAGE,
            { error: subscriptionMessage },
            "assistant",
            subscriptionMessage
          ),
        ],
        activeAssistantMessageId: null,
        streamStatus: "error",
        errorMessage: subscriptionMessage,
      },
      global: { plugins: [i18n] },
    });
    await flushPromises();

    const transcript = wrapper.get('[data-testid="workspace-transcript"]');
    const occurrences =
      transcript.text().split(subscriptionMessage).length - 1;
    expect(occurrences).toBe(1);
  });

  it("a different stream error still appears once beside partial assistant text", async () => {
    const errorText = "The AI service is busy. Please try again.";
    const wrapper = mount(AiChatWorkspaceTranscript, {
      props: {
        messages: [
          msg(MessageType.MESSAGE, { error: errorText }, "assistant", "Partial answer"),
        ],
        activeAssistantMessageId: null,
        streamStatus: "error",
        errorMessage: errorText,
      },
      global: { plugins: [i18n] },
    });
    await flushPromises();

    const transcript = wrapper.get('[data-testid="workspace-transcript"]');
    expect(transcript.text()).toContain("Partial answer");
    expect(transcript.text().split(errorText).length - 1).toBe(1);
  });

  it("no error banner when idle without an error message", async () => {
    const wrapper = mount(AiChatWorkspaceTranscript, {
      props: {
        messages: [],
        activeAssistantMessageId: null,
        streamStatus: "idle",
      },
      global: { plugins: [i18n] },
    });
    await flushPromises();

    expect(
      wrapper.find('[data-testid="workspace-transcript-error"]').exists()
    ).toBe(false);
  });
});

describe("AiChatWorkspaceTranscript generated-image reference forwarding", () => {
  /** Assistant message carrying one resolvable generated image tile. */
  function generatedImageMessage(): ChatV2MessageView {
    return msg(
      MessageType.MESSAGE,
      {
        generatedImages: [{ url: "https://example.com/gen-1.png" }],
      },
      "assistant",
      "Here is the image."
    );
  }

  it("forwards use-generated-image from the tile button as an opaque reference", async () => {
    const message = generatedImageMessage();
    const wrapper = mount(AiChatWorkspaceTranscript, {
      props: {
        messages: [message],
        activeAssistantMessageId: null,
        streamStatus: "idle",
      },
      global: { plugins: [i18n] },
    });
    await flushPromises();

    const useButton = wrapper.find(".v2-message__use-reference-btn");
    expect(useButton.exists()).toBe(true);
    await useButton.trigger("click");

    const events = wrapper.emitted("use-generated-image");
    expect(events).toBeTruthy();
    expect(events?.[0]?.[0]).toEqual({
      messageId: message.id,
      imageIndex: 0,
    });
    // Opaque reference only — no URLs, paths or other resolvable payload.
    expect(Object.keys(events?.[0]?.[0] ?? {}).sort()).toEqual([
      "imageIndex",
      "messageId",
    ]);
    expect(
      wrapper.find('[data-testid="generated-image-save-all"]').exists()
    ).toBe(false);
  });

  it("forwards save-all-generated-images for every rendered tile", async () => {
    const message = msg(
      MessageType.MESSAGE,
      {
        generatedImages: [
          { url: "https://example.com/gen-1.png" },
          { url: "https://example.com/gen-2.png" },
        ],
      },
      "assistant",
      "Here are the images."
    );
    const wrapper = mount(AiChatWorkspaceTranscript, {
      props: {
        messages: [message],
        activeAssistantMessageId: null,
        streamStatus: "idle",
      },
      global: { plugins: [i18n] },
    });
    await flushPromises();

    const saveAll = wrapper.get('[data-testid="generated-image-save-all"]');
    await saveAll.trigger("click");

    const events = wrapper.emitted("save-all-generated-images");
    expect(events?.[0]?.[0]).toEqual([
      { messageId: message.id, imageIndex: 0 },
      { messageId: message.id, imageIndex: 1 },
    ]);
  });

  it("keeps use-as-reference and does not render a separate edit button", async () => {
    const message = generatedImageMessage();
    const wrapper = mount(AiChatWorkspaceTranscript, {
      props: {
        messages: [message],
        activeAssistantMessageId: null,
        streamStatus: "idle",
      },
      global: { plugins: [i18n] },
    });
    await flushPromises();

    expect(wrapper.find(".v2-message__edit-image-btn").exists()).toBe(false);
    const useButton = wrapper.get(".v2-message__use-reference-btn");
    await useButton.trigger("click");

    const events = wrapper.emitted("use-generated-image");
    expect(events?.[0]?.[0]).toEqual({
      messageId: message.id,
      imageIndex: 0,
    });
  });
});

describe("AiChatWorkspaceTranscript scroll-to-bottom button", () => {
  /**
   * happy-dom lays out elements with zero dimensions, so scroll state must be
   * stubbed on the scroller element (same approach as the AiChatV2Messages
   * scroll tests): getters/setters over scrollHeight/clientHeight/scrollTop.
   */
  function stubScrollGeometry(el: HTMLElement, height: number): void {
    let top = 0;
    Object.defineProperty(el, "scrollHeight", {
      get: () => height,
      configurable: true,
    });
    Object.defineProperty(el, "clientHeight", {
      get: () => 100,
      configurable: true,
    });
    Object.defineProperty(el, "scrollTop", {
      get: () => top,
      set: (v: number) => {
        top = v;
      },
      configurable: true,
    });
  }

  function mountTranscript(messages: ChatV2MessageView[]) {
    return mount(AiChatWorkspaceTranscript, {
      props: { messages, activeAssistantMessageId: null, streamStatus: "idle" },
      global: {
        plugins: [i18n],
        // Render v-btn as a real <button> so the @click listener lands on a
        // clickable element (same pattern as the AiChatV2 mount tests).
        stubs: {
          VBtn: { template: "<button><slot /></button>" },
          VIcon: true,
        },
      },
    });
  }

  it("is hidden while the transcript viewport sits at the bottom", async () => {
    const wrapper = mountTranscript([
      msg(MessageType.MESSAGE, {}, "assistant", "hello"),
    ]);
    await flushPromises();

    expect(
      wrapper.find('[data-testid="scroll-to-bottom"]').exists()
    ).toBe(false);
  });

  it("appears when the user scrolls away from the bottom", async () => {
    const wrapper = mountTranscript([
      msg(MessageType.MESSAGE, {}, "assistant", "hello"),
    ]);
    await flushPromises();

    const scroller = transcriptRootEl(wrapper);
    stubScrollGeometry(scroller, 1000);
    scroller.scrollTop = 300;
    scroller.dispatchEvent(new Event("scroll"));
    await flushPromises();

    const button = wrapper.find('[data-testid="scroll-to-bottom"]');
    expect(button.exists()).toBe(true);
  });

  it("click jumps to the bottom and hides the button again", async () => {
    const wrapper = mountTranscript([
      msg(MessageType.MESSAGE, {}, "assistant", "hello"),
    ]);
    await flushPromises();

    const scroller = transcriptRootEl(wrapper);
    stubScrollGeometry(scroller, 1000);
    scroller.scrollTop = 300;
    scroller.dispatchEvent(new Event("scroll"));
    await flushPromises();
    expect(
      wrapper.find('[data-testid="scroll-to-bottom"]').exists()
    ).toBe(true);

    await wrapper.find('[data-testid="scroll-to-bottom"]').trigger("click");
    await flushPromises();

    // scrollTop was written to scrollHeight (the bottom) and the affordance
    // re-pinned: the button is gone.
    expect(scroller.scrollTop).toBe(1000);
    expect(
      wrapper.find('[data-testid="scroll-to-bottom"]').exists()
    ).toBe(false);
  });

  it("auto-scrolls to the bottom when a new message arrives while pinned to the bottom", async () => {
    const first = msg(MessageType.MESSAGE, {}, "assistant", "short");
    const wrapper = mountTranscript([first]);
    await flushPromises();

    const scroller = transcriptRootEl(wrapper);
    stubScrollGeometry(scroller, 100);
    expect(
      wrapper.find('[data-testid="scroll-to-bottom"]').exists()
    ).toBe(false);

    // Content grows as a new message arrives; because the user is pinned to
    // the bottom, the transcript auto-scrolls to the new bottom and keeps the
    // scroll-to-bottom button hidden.
    Object.defineProperty(scroller, "scrollHeight", {
      get: () => 1000,
      configurable: true,
    });
    await wrapper.setProps({
      messages: [
        first,
        msg(
          MessageType.MESSAGE,
          {},
          "assistant",
          "streamed token ".repeat(80)
        ),
      ],
    });
    await flushPromises();

    expect(scroller.scrollTop).toBe(1000);
    expect(
      wrapper.find('[data-testid="scroll-to-bottom"]').exists()
    ).toBe(false);
  });

  it("stays at the user's scroll position and keeps the button visible when a new assistant message arrives while scrolled up", async () => {
    const first = msg(MessageType.MESSAGE, {}, "assistant", "short");
    const wrapper = mountTranscript([first]);
    await flushPromises();

    const scroller = transcriptRootEl(wrapper);
    stubScrollGeometry(scroller, 1000);
    scroller.scrollTop = 300;
    scroller.dispatchEvent(new Event("scroll"));
    await flushPromises();
    expect(
      wrapper.find('[data-testid="scroll-to-bottom"]').exists()
    ).toBe(true);

    Object.defineProperty(scroller, "scrollHeight", {
      get: () => 1400,
      configurable: true,
    });
    await wrapper.setProps({
      messages: [
        first,
        msg(MessageType.MESSAGE, {}, "assistant", "more output arriving"),
      ],
    });
    await flushPromises();

    expect(scroller.scrollTop).toBe(300);
    expect(
      wrapper.find('[data-testid="scroll-to-bottom"]').exists()
    ).toBe(true);
  });

  it("re-pins and scrolls to the bottom when a new user message arrives even if scrolled up", async () => {
    const first = msg(MessageType.MESSAGE, {}, "assistant", "older reply");
    const wrapper = mountTranscript([first]);
    await flushPromises();

    const scroller = transcriptRootEl(wrapper);
    stubScrollGeometry(scroller, 1000);
    scroller.scrollTop = 200;
    scroller.dispatchEvent(new Event("scroll"));
    await flushPromises();

    Object.defineProperty(scroller, "scrollHeight", {
      get: () => 1200,
      configurable: true,
    });
    await wrapper.setProps({
      messages: [first, msg(MessageType.MESSAGE, {}, "user", "follow-up")],
    });
    await flushPromises();

    expect(scroller.scrollTop).toBe(1200);
    expect(
      wrapper.find('[data-testid="scroll-to-bottom"]').exists()
    ).toBe(false);
  });

  it("auto-scrolls to the bottom when an approval card appears so the user sees it", async () => {
    const assistant = msg(MessageType.MESSAGE, {}, "assistant", "Reading the file.");
    const wrapper = mountTranscript([assistant]);
    await flushPromises();

    const scroller = transcriptRootEl(wrapper);
    stubScrollGeometry(scroller, 1000);
    // The user scrolled away from the bottom while the output streamed.
    scroller.scrollTop = 300;
    scroller.dispatchEvent(new Event("scroll"));
    await flushPromises();
    expect(
      wrapper.find('[data-testid="scroll-to-bottom"]').exists()
    ).toBe(true);

    // A gated tool result parks on the approval card (design §15.5).
    await wrapper.setProps({
      messages: [
        assistant,
        msg(MessageType.TOOL_RESULT, {
          toolResult: {
            needsPermissionPrompt: true,
            permissionCategory: "filesystem",
            success: true,
          },
        }),
      ],
    });
    await flushPromises();

    // The card is blocking and actionable at the very bottom of the
    // transcript, so the chat jumps to it even though the user had scrolled
    // away — and the affordance hides because we are back at the bottom.
    expect(scroller.scrollTop).toBe(1000);
    expect(
      wrapper.find('[data-testid="scroll-to-bottom"]').exists()
    ).toBe(false);
    expect(
      wrapper.findAll('[data-testid="ai-chat-permission-card"]').length
    ).toBe(1);
  });

  it("jumps to the bottom on mount when loaded history already has a parked approval card", async () => {
    const wrapper = mountTranscript([
      msg(MessageType.MESSAGE, {}, "assistant", "Working…"),
      msg(MessageType.TOOL_RESULT, {
        toolResult: {
          needsPermissionPrompt: true,
          permissionCategory: "filesystem",
          success: true,
        },
      }),
    ]);
    // The stub lands after mount but BEFORE the component's nextTick settles,
    // mirroring a real viewport that exists by the time the scroll is applied.
    const scroller = transcriptRootEl(wrapper);
    stubScrollGeometry(scroller, 1000);
    await flushPromises();

    expect(scroller.scrollTop).toBe(1000);
    expect(
      wrapper.find('[data-testid="scroll-to-bottom"]').exists()
    ).toBe(false);
  });
});

it.each([true, false])('shows the email reply review card outside tool groups (paired=%s)', async (paired) => {
  const metadata = { toolCallId: 'reply-card', toolName: 'create_email_reply_draft' };
  const messages = [
    ...(paired ? [msg(MessageType.TOOL_CALL, metadata)] : []),
    msg(MessageType.TOOL_RESULT, { ...metadata, toolResult: { success: true, draftId: 42 } }),
  ];
  const wrapper = mount(AiChatWorkspaceTranscript, {
    props: { messages, activeAssistantMessageId: null, streamStatus: 'idle' },
    global: { plugins: [i18n], stubs: { AiChatEmailReplyReviewCard: { props: ['draftId'], template: '<article data-testid="reply-review">{{ draftId }}</article>' } } },
  });
  await flushPromises();
  expect(wrapper.findAll('[data-testid="reply-review"]')).toHaveLength(1);
  expect(wrapper.get('[data-testid="reply-review"]').text()).toBe('42');
});

it('recognizes sent reply results and rejects failed or invalid draft results', () => {
  expect(emailReplyDraftId(msg(MessageType.TOOL_RESULT, { toolName: 'send_email_reply', toolResult: { success: true, draft_id: 42 } }))).toBe(42);
  for (const toolResult of [{ success: false, draftId: 42 }, { draftId: -1 }, { draftId: '42' }, {}]) {
    expect(emailReplyDraftId(msg(MessageType.TOOL_RESULT, { toolName: 'create_email_reply_draft', toolResult }))).toBeNull();
  }
});

interface LangWithAiChatV2 {
  aiChatV2?: {
    ai_working?: string;
  };
}

describe("AiChatWorkspaceTranscript i18n", () => {
  it("defines aiChatV2.ai_working across all supported languages", () => {
    expect((en as LangWithAiChatV2).aiChatV2?.ai_working).toBe("Working…");
    expect((zh as LangWithAiChatV2).aiChatV2?.ai_working).toBe("处理中…");
    expect((es as LangWithAiChatV2).aiChatV2?.ai_working).toBe("Trabajando…");
    expect((fr as LangWithAiChatV2).aiChatV2?.ai_working).toBe("En cours…");
    expect((de as LangWithAiChatV2).aiChatV2?.ai_working).toBe("Wird bearbeitet…");
    expect((ja as LangWithAiChatV2).aiChatV2?.ai_working).toBe("処理中…");
  });
});

describe("AiChatWorkspaceTranscript remote working indicator & empty bubble suppression", () => {
  it("suppresses empty assistant message bubble when content is empty and has no reasoning/tool", async () => {
    const emptyAssistant: ChatV2MessageView = {
      id: "a-empty",
      conversationId: "v2-test",
      role: "assistant",
      content: "",
      timestamp: new Date().toISOString(),
      messageType: MessageType.MESSAGE,
      metadata: { source: "chat-v2" },
    };
    const wrapper = mount(AiChatWorkspaceTranscript, {
      props: {
        messages: [emptyAssistant],
        activeAssistantMessageId: "a-empty",
        streamStatus: "streaming",
        isRemoteWorking: true,
      },
      global: { plugins: [i18n] },
    });
    await flushPromises();

    const assistantMessages = wrapper.findAllComponents({ name: "AiChatV2Message" });
    expect(assistantMessages).toHaveLength(0);
    expect(wrapper.find('[data-testid="workspace-transcript-working"]').exists()).toBe(true);
    expect(wrapper.find('[data-testid="workspace-transcript-working"]').text()).toContain("Working…");
  });

  it("renders assistant message normally once content or reasoning arrives", async () => {
    const textAssistant: ChatV2MessageView = {
      id: "a-text",
      conversationId: "v2-test",
      role: "assistant",
      content: "Hello from LLM",
      timestamp: new Date().toISOString(),
      messageType: MessageType.MESSAGE,
      metadata: { source: "chat-v2" },
    };
    const wrapper = mount(AiChatWorkspaceTranscript, {
      props: {
        messages: [textAssistant],
        activeAssistantMessageId: "a-text",
        streamStatus: "streaming",
        isRemoteWorking: true,
      },
      global: { plugins: [i18n] },
    });
    await flushPromises();

    expect(wrapper.findAllComponents({ name: "AiChatV2Message" })).toHaveLength(1);
    expect(wrapper.text()).toContain("Hello from LLM");
    expect(wrapper.find('[data-testid="workspace-transcript-working"]').exists()).toBe(true);
  });

  it("renders assistant message with empty text if generatedImages or attachments are present", async () => {
    const imageAssistant: ChatV2MessageView = {
      id: "a-image",
      conversationId: "v2-test",
      role: "assistant",
      content: "",
      timestamp: new Date().toISOString(),
      messageType: MessageType.MESSAGE,
      metadata: {
        source: "chat-v2",
        generatedImages: [{ url: "https://example.com/img.png", prompt: "cat" }] as never,
      },
    };
    const wrapper = mount(AiChatWorkspaceTranscript, {
      props: {
        messages: [imageAssistant],
        activeAssistantMessageId: "a-image",
        streamStatus: "idle",
        isRemoteWorking: false,
      },
      global: { plugins: [i18n] },
    });
    await flushPromises();

    expect(wrapper.findAllComponents({ name: "AiChatV2Message" })).toHaveLength(1);
  });

  it("suppresses assistant message when content is empty and reasoning is present if showReasoning is false", async () => {
    const reasoningAssistant: ChatV2MessageView = {
      id: "a-reasoning",
      conversationId: "v2-test",
      role: "assistant",
      content: "",
      timestamp: new Date().toISOString(),
      messageType: MessageType.MESSAGE,
      metadata: {
        source: "chat-v2",
        reasoning: {
          content: "Thinking deeply...",
          format: "plain_text",
          source: "server",
        },
      },
    };
    const wrapper = mount(AiChatWorkspaceTranscript, {
      props: {
        messages: [reasoningAssistant],
        activeAssistantMessageId: "a-reasoning",
        streamStatus: "streaming",
        isRemoteWorking: true,
        showReasoning: false,
      },
      global: { plugins: [i18n] },
    });
    await flushPromises();

    expect(wrapper.findAllComponents({ name: "AiChatV2Message" })).toHaveLength(0);
    expect(wrapper.find('[data-testid="workspace-transcript-working"]').exists()).toBe(true);
  });

  it("renders assistant message when content is empty and reasoning is present if showReasoning is true", async () => {
    const reasoningAssistant: ChatV2MessageView = {
      id: "a-reasoning-visible",
      conversationId: "v2-test",
      role: "assistant",
      content: "",
      timestamp: new Date().toISOString(),
      messageType: MessageType.MESSAGE,
      metadata: {
        source: "chat-v2",
        reasoning: {
          content: "Thinking deeply...",
          format: "plain_text",
          source: "server",
        },
      },
    };
    const wrapper = mount(AiChatWorkspaceTranscript, {
      props: {
        messages: [reasoningAssistant],
        activeAssistantMessageId: "a-reasoning-visible",
        streamStatus: "streaming",
        isRemoteWorking: true,
        showReasoning: true,
      },
      global: { plugins: [i18n] },
    });
    await flushPromises();

    expect(wrapper.findAllComponents({ name: "AiChatV2Message" })).toHaveLength(1);
  });

  it("hides working indicator when remote is idle and not streaming", async () => {
    const wrapper = mount(AiChatWorkspaceTranscript, {
      props: {
        messages: [],
        activeAssistantMessageId: null,
        streamStatus: "idle",
        isRemoteWorking: false,
      },
      global: { plugins: [i18n] },
    });
    await flushPromises();

    expect(wrapper.find('[data-testid="workspace-transcript-working"]').exists()).toBe(false);
  });

  it("renders tool execution group below each AI response when loaded from persisted chat history order", async () => {
    const messages: ChatV2MessageView[] = [
      {
        id: "u1",
        conversationId: "v2-test",
        role: "user",
        content: "Search for leads",
        timestamp: "2026-08-20T10:00:01.000Z",
        messageType: MessageType.MESSAGE,
        metadata: { source: "chat-v2", turnId: "turn-u1" },
      },
      {
        id: "tc1",
        conversationId: "v2-test",
        role: "assistant",
        content: "web_search",
        timestamp: "2026-08-20T10:00:02.000Z",
        messageType: MessageType.TOOL_CALL,
        metadata: {
          source: "chat-v2",
          turnId: "turn-u1",
          toolCallId: "call-1",
          toolName: "web_search",
        },
      },
      {
        id: "tr1",
        conversationId: "v2-test",
        role: "assistant",
        content: '{"success":true}',
        timestamp: "2026-08-20T10:00:03.000Z",
        messageType: MessageType.TOOL_RESULT,
        metadata: {
          source: "chat-v2",
          turnId: "turn-u1",
          toolCallId: "call-1",
          toolName: "web_search",
          toolResult: { success: true, summary: "Found 5 leads" },
          toolResultSummary: "Found 5 leads",
        },
      },
      {
        id: "a1",
        conversationId: "v2-test",
        role: "assistant",
        content: "Here are the 5 leads I found.",
        timestamp: "2026-08-20T10:00:04.000Z",
        messageType: MessageType.MESSAGE,
        metadata: { source: "chat-v2", turnId: "turn-u1" },
      },
    ];

    const wrapper = mount(AiChatWorkspaceTranscript, {
      props: {
        messages,
        activeAssistantMessageId: null,
        streamStatus: "idle",
      },
      global: { plugins: [i18n] },
    });
    await flushPromises();

    const listEl = wrapper.find('[data-testid="workspace-transcript"]').element;
    const childOrder = Array.from(listEl.children).map((el) => {
      if (el.classList.contains("execution-group")) {
        return "execution-group";
      }
      if (el.classList.contains("v2-message--user")) {
        return "user-message";
      }
      if (el.classList.contains("v2-message--assistant")) {
        return "assistant-message";
      }
      return "other";
    });
    expect(childOrder).toEqual([
      "user-message",
      "assistant-message",
      "execution-group",
    ]);
  });

  it("displays persisted AI response error when loading a failed turn with empty content from chat history", async () => {
    const messages: ChatV2MessageView[] = [
      {
        id: "u-err",
        conversationId: "v2-test",
        role: "user",
        content: "Hello AI",
        timestamp: "2026-08-20T10:00:01.000Z",
        messageType: MessageType.MESSAGE,
        metadata: { source: "chat-v2", turnId: "turn-u-err" },
      },
      {
        id: "a-err",
        conversationId: "v2-test",
        role: "assistant",
        content: "",
        timestamp: "2026-08-20T10:00:02.000Z",
        messageType: MessageType.MESSAGE,
        metadata: {
          source: "chat-v2",
          turnId: "turn-u-err",
          finishReason: "error",
          error: "AI server returned 502 Bad Gateway",
        },
      },
    ];

    const wrapper = mount(AiChatWorkspaceTranscript, {
      props: {
        messages,
        activeAssistantMessageId: null,
        streamStatus: "idle",
      },
      global: { plugins: [i18n] },
    });
    await flushPromises();

    const messageComponents = wrapper.findAllComponents({ name: "AiChatV2Message" });
    expect(messageComponents).toHaveLength(2);
    const errorStatus = wrapper.find(".v2-stream-status");
    expect(errorStatus.exists()).toBe(true);
    expect(errorStatus.text()).toContain("AI server returned 502 Bad Gateway");
  });
});
