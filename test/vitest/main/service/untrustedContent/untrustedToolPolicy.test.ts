import { describe, expect, it } from "vitest";
import {
  DEFAULT_MAX_UNTRUSTED_EMAIL_ACTIONS_PER_RUN,
  DEFAULT_MAX_UNTRUSTED_FILE_WRITES_PER_RUN,
  ESCALATION_TOOLS,
  MAX_NEW_HOSTS_PER_TURN,
  OPT_IN_CONFIRMATION_PHRASES,
  SINK_TOOLS,
  UNTRUSTED_SOURCE_TOOLS,
  isEscalationTool,
  isSinkTool,
  isUntrustedSourceTool,
  resolveDefaultTaintForTool,
} from "@/config/untrustedToolPolicy";

describe("untrustedToolPolicy", () => {
  describe("SINK_TOOLS", () => {
    it("contains the core side-effect tools", () => {
      for (const name of [
        "send_email_reply",
        "start_email_send_task",
        "send_email_forward",
        "draft_outbound_email_batch",
        "create_email_reply_draft",
        "file_write",
        "file_edit",
        "run_skill_script",
        "shell_execute",
        "create_ai_message_task",
        "create_schedule",
        "update_schedule",
        "create_html_artifact",
        "browser_navigate",
        "browser_run_actions",
        "knowledge_library_delete_document",
      ]) {
        expect(SINK_TOOLS.has(name), `expected sink: ${name}`).toBe(true);
      }
    });

    it("is a superset of ESCALATION_TOOLS", () => {
      for (const name of ESCALATION_TOOLS) {
        expect(SINK_TOOLS.has(name), `escalation ${name} must be a sink`).toBe(
          true,
        );
      }
    });
  });

  describe("ESCALATION_TOOLS", () => {
    it("contains capability-changing tools", () => {
      for (const name of [
        "shell_execute",
        "run_skill_script",
        "use_skill",
        "create_schedule",
        "update_schedule",
        "create_ai_message_task",
        "update_ai_message_task",
        "proxy_create",
        "proxy_update",
        "proxy_delete",
      ]) {
        expect(isEscalationTool(name)).toBe(true);
      }
    });
  });

  describe("UNTRUSTED_SOURCE_TOOLS", () => {
    it("contains the untrusted readers", () => {
      for (const name of [
        "read_url_content",
        "analyze_website",
        "analyze_website_batch",
        "analyze_websites",
        "scrape_urls_from_search_engine",
        "extract_contact_info",
        "extract_emails_from_urls",
        "search_maps_businesses",
        "get_email_message",
        "fetch_unread_emails",
        "search_emails",
        "get_email_search_task_emails",
        "read_attachment_content",
        "knowledge_library_search",
        "browser_observe",
        "browser_get_status",
        "tool_result_read",
        "tool_result_search",
      ]) {
        expect(
          isUntrustedSourceTool(name),
          `expected untrusted source: ${name}`,
        ).toBe(true);
      }
    });

    it("treats every mcp_ tool as an untrusted source", () => {
      expect(isUntrustedSourceTool("mcp_github__create_issue")).toBe(true);
      expect(isUntrustedSourceTool("mcp_search")).toBe(true);
    });

    it("rejects trusted tools", () => {
      expect(isUntrustedSourceTool("file_read")).toBe(false);
      expect(isUntrustedSourceTool("list_email_search_tasks")).toBe(false);
      expect(isUntrustedSourceTool("")).toBe(false);
    });
  });

  describe("resolveDefaultTaintForTool", () => {
    it("maps read_url_content raw mode to high", () => {
      expect(
        resolveDefaultTaintForTool("read_url_content", { mode: "raw" }),
      ).toBe("high");
    });

    it("maps read_url_content extract/contacts mode to low", () => {
      expect(
        resolveDefaultTaintForTool("read_url_content", { mode: "extract" }),
      ).toBe("low");
      expect(
        resolveDefaultTaintForTool("read_url_content", { mode: "contacts" }),
      ).toBe("low");
      expect(resolveDefaultTaintForTool("read_url_content")).toBe("low");
    });

    it("maps external sender and document content to high", () => {
      expect(resolveDefaultTaintForTool("get_email_message")).toBe("high");
      expect(resolveDefaultTaintForTool("fetch_unread_emails")).toBe("high");
      expect(resolveDefaultTaintForTool("read_attachment_content")).toBe(
        "high",
      );
      expect(resolveDefaultTaintForTool("knowledge_library_search")).toBe(
        "high",
      );
      expect(resolveDefaultTaintForTool("browser_observe")).toBe("high");
    });

    it("maps search snippets and website analysis to high", () => {
      expect(resolveDefaultTaintForTool("scrape_urls_from_search_engine")).toBe(
        "high",
      );
      expect(resolveDefaultTaintForTool("analyze_website")).toBe("high");
    });

    it("maps structured contact extraction to low", () => {
      expect(resolveDefaultTaintForTool("extract_contact_info")).toBe("low");
      expect(resolveDefaultTaintForTool("search_maps_businesses")).toBe("low");
    });

    it("fails closed to high for mcp tools", () => {
      expect(resolveDefaultTaintForTool("mcp_notes__read")).toBe("high");
    });
  });

  it("exposes per-run cap defaults and url host budget", () => {
    expect(DEFAULT_MAX_UNTRUSTED_EMAIL_ACTIONS_PER_RUN).toBe(20);
    expect(DEFAULT_MAX_UNTRUSTED_FILE_WRITES_PER_RUN).toBe(20);
    expect(MAX_NEW_HOSTS_PER_TURN).toBe(5);
  });

  it("exposes the localized opt-in confirmation phrases", () => {
    expect(OPT_IN_CONFIRMATION_PHRASES).toEqual([
      "ALLOW",
      "允许",
      "PERMITIR",
      "AUTORISER",
      "ERLAUBEN",
      "許可",
    ]);
  });
});
