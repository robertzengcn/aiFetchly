import { describe, it, expect, vi, beforeEach } from "vitest";
import { setLocationBackfillReady } from "@/service/emailOrganization/emailOrganizationReadiness";
import type { SkillExecutionContext } from "@/entityTypes/skillTypes";

// R16/R03/R10 review coverage: entitlement gate before parse, scheduled
// origin guard, and the honest R10 outcome envelope mapping.

const aiEnabled = { value: true };
vi.mock("@/service/AiFeatureGate", () => ({
  ensureHostedAiEnabled: (): Promise<boolean> => Promise.resolve(aiEnabled.value),
  isAiEnabled: (): boolean => aiEnabled.value,
}));

const moveTrash = vi.fn();
vi.mock("@/service/emailOrganization/EmailMailboxActionService", () => ({
  EmailMailboxActionService: class {
    constructor() {
      return { trashMessage: moveTrash };
    }
  },
}));

const sendForward = vi.fn();
vi.mock("@/service/emailOrganization/EmailForwardDeliveryService", () => ({
  EmailForwardDeliveryService: class {
    constructor() {
      return { sendApprovedForward: sendForward };
    }
  },
}));

const createDraftMock = vi.fn();
vi.mock("@/service/emailOrganization/EmailForwardDraftService", () => ({
  EmailForwardDraftService: class {
    constructor() {
      return { createDraft: createDraftMock };
    }
  },
}));

const findForwardedRecipientsMock = vi.fn();
vi.mock("@/modules/EmailOrganizationOperationModule", () => ({
  EmailOrganizationOperationModule: class {
    findForwardedRecipientsByMessageIds = findForwardedRecipientsMock;
  },
}));

const readDraftMock = vi.fn();
const readRevisionMock = vi.fn();
vi.mock("@/modules/EmailForwardDraftModule", () => ({
  EmailForwardDraftModule: class {
    readDraft = readDraftMock;
    readRevision = readRevisionMock;
  },
}));

vi.mock("@/modules/EmailOrganizationAuthorizationModule", () => ({
  EmailOrganizationAuthorizationModule: class {
    issue = vi.fn().mockResolvedValue({ id: 5 });
  },
}));

import {
  createEmailForwardDraft,
  moveEmailToTrash,
  sendEmailForward,
  restoreEmail,
} from "@/service/EmailOrganizationAiTools";

const baseContext: SkillExecutionContext = {
  conversationId: "c1",
  toolCallId: "t1",
};

describe("R16 — entitlement gate before parsing (review)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    aiEnabled.value = true;
    // R6-10: the readiness gate runs BEFORE entitlement (host infra state).
    // The startup backfill completed in this simulated process, so the
    // AI_DISABLED assertion tests the entitlement gate specifically.
    setLocationBackfillReady(true);
    findForwardedRecipientsMock.mockResolvedValue({});
    readDraftMock.mockResolvedValue({ id: 11, messageId: 100, status: "ready" });
    readRevisionMock.mockResolvedValue({
      id: 21,
      draftId: 11,
      composedHash: "a".repeat(64),
      envelopeRecipientsJson: JSON.stringify(["a@b.test"]),
    });
  });

  for (const [name, call] of [
    ["move_email_to_trash", (): Promise<unknown> => moveEmailToTrash({}, baseContext)],
    ["send_email_forward", (): Promise<unknown> => sendEmailForward({ draft_id: 1, revision_id: 1 }, baseContext)],
    ["restore_email", (): Promise<unknown> => restoreEmail({ operation_id: "op-12345678" }, baseContext)],
  ] as const) {
    it(`returns AI_DISABLED before any work for ${name} when AI is off`, async () => {
      aiEnabled.value = false;
      const result = (await call()) as { success: boolean; code?: string };
      expect(result.success).toBe(false);
      if (!result.success) expect(result.code).toBe("AI_DISABLED");
      expect(moveTrash).not.toHaveBeenCalled();
      expect(sendForward).not.toHaveBeenCalled();
    });
  }
});

describe("R03 — scheduled-origin service guard (review)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    aiEnabled.value = true;
  });

  it("refuses mutations from scheduled executions before dispatch", async () => {
    const result = await moveEmailToTrash(
      { message_id: 42 },
      { ...baseContext, scheduledOrigin: true }
    );
    expect(result.success).toBe(false);
    if (!result.success) expect(result.code).toBe("ACTION_NOT_AUTHORIZED");
    expect(moveTrash).not.toHaveBeenCalled();
  });
});

describe("R10 — honest outcome envelope (review)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    aiEnabled.value = true;
    moveTrash.mockResolvedValue({
      success: false,
      errorCode: "SOURCE_NOT_FOUND",
    });
  });

  it("maps a refused mailbox action to a failure envelope with the code", async () => {
    const result = await moveEmailToTrash({ message_id: 42 }, baseContext);
    expect(result.success).toBe(false);
    if (!result.success) expect(result.code).toBe("SOURCE_NOT_FOUND");
  });

  it("surfaces partial recipient acceptance as a non-success envelope", async () => {
    const { EmailForwardDraftService: _x } = await import("@/service/emailOrganization/EmailForwardDraftService");
    void _x;
    sendForward.mockResolvedValue({
      status: "submitted",
      outcome: "partially_succeeded",
      operationId: "op-1",
      accepted: ["a@b.test"],
      rejected: ["c@d.test"],
      unknown: [],
      requestCorrelationId: "r1",
    });
    const result = await sendEmailForward({ draft_id: 11, revision_id: 21 }, baseContext);
    expect(result.success).toBe(false);
    if (!result.success) {
      expect(result.code).toBe("PARTIAL_RECIPIENT_ACCEPTANCE");
      expect(result.result).toBeDefined();
    }
  });
});

describe("Duplicate-forward skipping (ALREADY_FORWARDED)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    aiEnabled.value = true;
    setLocationBackfillReady(true);
    findForwardedRecipientsMock.mockResolvedValue({});
    createDraftMock.mockResolvedValue({
      draftId: 99,
      revisionId: 101,
      messageId: 500,
      to: ["new@example.test"],
    });
    readDraftMock.mockResolvedValue({ id: 11, messageId: 500, status: "ready" });
    readRevisionMock.mockResolvedValue({
      id: 21,
      draftId: 11,
      composedHash: "a".repeat(64),
      envelopeRecipientsJson: JSON.stringify(["zengjianze@gmail.com"]),
    });
    sendForward.mockResolvedValue({
      status: "submitted",
      outcome: "succeeded",
      operationId: "op-2",
      accepted: ["zengjianze@gmail.com"],
      rejected: [],
      unknown: [],
      sentCopyStatus: "saved",
      requestCorrelationId: "r2",
    });
  });

  it("skips create_email_forward_draft when all recipients were already forwarded (case-insensitive)", async () => {
    findForwardedRecipientsMock.mockResolvedValue({
      500: ["zengjianze@gmail.com"],
    });
    const result = await createEmailForwardDraft(
      { message_id: 500, to: ["ZengJianZe@Gmail.com"] },
      baseContext
    );
    expect(result.success).toBe(false);
    if (!result.success) {
      expect(result.code).toBe("ALREADY_FORWARDED");
      expect(result.result).toMatchObject({
        skipped: true,
        message_id: 500,
        already_forwarded_to: ["zengjianze@gmail.com"],
      });
    }
    expect(createDraftMock).not.toHaveBeenCalled();
  });

  it("filters out already-forwarded recipients when mixed with new recipients", async () => {
    findForwardedRecipientsMock.mockResolvedValue({
      500: ["zengjianze@gmail.com"],
    });
    const result = await createEmailForwardDraft(
      { message_id: 500, to: ["zengjianze@gmail.com", "new@example.test"] },
      baseContext
    );
    expect(result.success).toBe(true);
    expect(createDraftMock).toHaveBeenCalledWith(
      expect.objectContaining({
        messageId: 500,
        to: ["new@example.test"],
      })
    );
    if (result.success) {
      expect(result.skipped_already_forwarded_to).toEqual(["zengjianze@gmail.com"]);
    }
  });

  it("allows create_email_forward_draft when allow_reforward is explicitly true", async () => {
    findForwardedRecipientsMock.mockResolvedValue({
      500: ["zengjianze@gmail.com"],
    });
    const result = await createEmailForwardDraft(
      { message_id: 500, to: ["zengjianze@gmail.com"], allow_reforward: true },
      baseContext
    );
    expect(result.success).toBe(true);
    expect(createDraftMock).toHaveBeenCalledTimes(1);
    expect(findForwardedRecipientsMock).not.toHaveBeenCalled();
  });

  it("skips send_email_forward when a new draft targets only already-forwarded recipients", async () => {
    findForwardedRecipientsMock.mockResolvedValue({
      500: ["zengjianze@gmail.com"],
    });
    const result = await sendEmailForward(
      { draft_id: 11, revision_id: 21 },
      baseContext
    );
    expect(result.success).toBe(false);
    if (!result.success) {
      expect(result.code).toBe("ALREADY_FORWARDED");
      expect(result.result).toMatchObject({
        skipped: true,
        message_id: 500,
        draft_id: 11,
        already_forwarded_to: ["zengjianze@gmail.com"],
      });
    }
    expect(sendForward).not.toHaveBeenCalled();
  });

  it("allows send_email_forward when allow_reforward is explicitly true", async () => {
    findForwardedRecipientsMock.mockResolvedValue({
      500: ["zengjianze@gmail.com"],
    });
    const result = await sendEmailForward(
      { draft_id: 11, revision_id: 21, allow_reforward: true },
      baseContext
    );
    expect(result.success).toBe(true);
    expect(sendForward).toHaveBeenCalledTimes(1);
  });
});
