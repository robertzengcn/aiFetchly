import { describe, test, expect, beforeEach, afterEach, vi } from "vitest";
import { emailReplyDraftUpdateInputSchema } from "@/schemas/ipc/emailReply";
import { EMAIL_REPLY_DRAFT_UPDATE } from "@/config/channellist";

const handlers = new Map<string, (...args: unknown[]) => Promise<unknown>>();
vi.mock("electron", () => ({
  BrowserWindow: { getAllWindows: (): unknown[] => [] },
  ipcMain: {
    handle: (channel: string, fn: (...args: unknown[]) => Promise<unknown>): void => {
      handlers.set(channel, fn);
    },
  },
}));

const mockDraftRead = vi.hoisted(() => vi.fn());
const mockDraftUpdateBody = vi.hoisted(() => vi.fn().mockResolvedValue(undefined));
const mockAuditCreate = vi.hoisted(() => vi.fn().mockResolvedValue(undefined));
const mockMaterializeRevision1 = vi.hoisted(() =>
  vi.fn().mockResolvedValue({ revisionId: 2, revisionNumber: 2, contentHash: "h" })
);

vi.mock("@/modules/EmailReplyDraftModule", () => ({
  EmailReplyDraftModule: class {
    read = mockDraftRead;
    updateBody = mockDraftUpdateBody;
  },
}));

vi.mock("@/modules/EmailReplyAuditLogModule", () => ({
  EmailReplyAuditLogModule: class {
    create = mockAuditCreate;
  },
}));

vi.mock("@/service/emailReply/EmailReplyRevisionMaterializer", () => ({
  materializeRevision1: mockMaterializeRevision1,
}));

vi.mock("@/modules/Logger", () => ({
  log: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

vi.mock("@/modules/token", () => ({
  Token: class {
    getValue(): string {
      return "";
    }
  },
}));

import { registerEmailReceiveIpcHandlers } from "@/main-process/communication/emailReceive-ipc";

interface Envelope<T = unknown> {
  status: boolean;
  msg: string;
  data: T;
}

describe("EMAIL_REPLY_DRAFT_UPDATE IPC & schema", () => {
  beforeEach(() => {
    handlers.clear();
    registerEmailReceiveIpcHandlers();
  });

  afterEach(() => {
    vi.clearAllMocks();
  });

  test("schema rejects whitespace-only subject and bodyText and trims subject", () => {
    const schema = emailReplyDraftUpdateInputSchema();
    expect(
      schema.safeParse({ id: 1, subject: "   ", bodyText: "Valid body" }).success
    ).toBe(false);
    expect(
      schema.safeParse({ id: 1, subject: "Re: Hi", bodyText: "  \n\t " }).success
    ).toBe(false);

    const parsed = schema.parse({
      id: 1,
      subject: "  Re: Updated  ",
      bodyText: "Updated reply body",
    });
    expect(parsed.subject).toBe("Re: Updated");
    expect(parsed.bodyText).toBe("Updated reply body");
  });

  test.each(["sent", "sending", "delivery_unknown", "discarded"] as const)(
    "refuses editing draft in '%s' state",
    async (status) => {
      mockDraftRead.mockResolvedValue({
        id: 10,
        status,
        senderAddress: "support@example.com",
        recipientAddress: "customer@example.com",
        emailServiceId: 5,
        messageId: 42,
      });

      const handler = handlers.get(EMAIL_REPLY_DRAFT_UPDATE);
      expect(handler).toBeDefined();

      const res = (await handler!(
        {},
        JSON.stringify({ id: 10, subject: "Re: Test", bodyText: "New body" })
      )) as Envelope;

      expect(res.status).toBe(false);
      expect(res.msg).toContain(status);
      expect(mockMaterializeRevision1).not.toHaveBeenCalled();
      expect(mockDraftUpdateBody).not.toHaveBeenCalled();
    }
  );

  test.each(["draft", "approved", "failed"] as const)(
    "allows editing draft in '%s' state",
    async (status) => {
      mockDraftRead.mockResolvedValue({
        id: 11,
        status,
        senderAddress: "support@example.com",
        recipientAddress: "customer@example.com",
        emailServiceId: 5,
        messageId: 42,
      });

      const handler = handlers.get(EMAIL_REPLY_DRAFT_UPDATE);
      const res = (await handler!(
        {},
        JSON.stringify({
          id: 11,
          subject: "  Re: Edited  ",
          bodyText: "Edited body",
          bodyHtml: null,
        })
      )) as Envelope<{ id: number }>;

      expect(res.status).toBe(true);
      expect(res.data).toEqual({ id: 11 });
      expect(mockMaterializeRevision1).toHaveBeenCalledWith(
        expect.anything(),
        expect.objectContaining({
          draftId: 11,
          actor: "user",
          subject: "Re: Edited",
          bodyText: "Edited body",
          bodyHtml: null,
        })
      );
    }
  );
});
