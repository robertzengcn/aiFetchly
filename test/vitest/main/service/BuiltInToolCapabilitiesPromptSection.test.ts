import { describe, expect, it } from "vitest";
import { buildBuiltInToolCapabilitiesSection } from "@/service/BuiltInToolCapabilitiesPromptSection";

/**
 * Tests for the system-level "Built-in Tool Capabilities" table injected into
 * the AI Chat V2 system prompt. The block steers the model to the correct
 * specialized tool (or to tool_catalog_search to load it) for every
 * contextual/deferred built-in capability, so the model does not fall back to
 * always-loaded file tools or paste output into chat.
 */
describe("buildBuiltInToolCapabilitiesSection", () => {
  it("returns a non-empty, deterministic guidance block", () => {
    const s = buildBuiltInToolCapabilitiesSection();
    expect(typeof s).toBe("string");
    expect(s.length).toBeGreaterThan(0);
    // Pure function: stable across calls.
    expect(buildBuiltInToolCapabilitiesSection()).toBe(s);
  });

  it("covers every contextual/deferred built-in tool family", () => {
    const s = buildBuiltInToolCapabilitiesSection();
    // Each family's representative tool name must appear.
    const must = [
      "create_html_artifact",
      "file_write",
      "file_edit",
      "attach_local_images",
      "process_artifact_batch",
      "export_generated_artifacts",
      "list_email_inboxes",
      "fetch_unread_emails",
      "list_email_services",
      "start_email_send_task",
      "check_email_replied",
      "create_email_reply_draft",
      "send_email_reply",
      "list_schedules",
      "create_schedule",
      "list_ai_message_tasks",
      "get_ai_message_task",
      "create_ai_message_task",
      "update_ai_message_task",
      "knowledge_library_import_attachment",
      "scrape_urls_from_search_engine",
      "extract_contact_info",
      "verify_contact_info",
      "shell_execute",
      "conversation_tool_history",
      // Durable user-memory family.
      "save_user_memory",
      "list_user_memories",
      "delete_user_memory",
      "save_workspace_memory",
      "list_workspace_memories",
      "delete_workspace_memory",
    ];
    for (const name of must) {
      expect(s).toContain(name);
    }
    // D-FR-10c: the browser rows are gated — pass the FULL capability set
    // so every browser family is covered here.
    const full = buildBuiltInToolCapabilitiesSection({
      managedBrowser: true,
      runner: true,
      signIn: true,
      proxy: true,
    });
    for (const name of [
      "browser_start_session",
      "browser_execute_task",
      "browser_sign_in",
      "proxy_list",
      "browser_site_upsert",
      "run_browser_tasks",
    ]) {
      expect(full).toContain(name);
    }
  });

  it("D-FR-10c: browser rows are feature-conditional", () => {
    // No capability info at all: NO browser rows (fail closed).
    const none = buildBuiltInToolCapabilitiesSection();
    expect(none).not.toContain("browser_start_session");
    expect(none).not.toContain("browser_execute_task");
    // The managed browser without acceleration: the runner rows are
    // hidden, the rest stay.
    const basic = buildBuiltInToolCapabilitiesSection({
      managedBrowser: true,
      runner: false,
      signIn: true,
      proxy: true,
    });
    expect(basic).toContain("browser_start_session");
    expect(basic).toContain("browser_sign_in");
    expect(basic).toContain("browser_set_proxy");
    expect(basic).not.toContain("browser_execute_task");
    expect(basic).not.toContain("run_browser_tasks");
    // Kill switches hide their own rows.
    const noSignIn = buildBuiltInToolCapabilitiesSection({
      managedBrowser: true,
      runner: true,
      signIn: false,
      proxy: false,
    });
    expect(noSignIn).toContain("browser_execute_task");
    expect(noSignIn).not.toContain("browser_sign_in");
    expect(noSignIn).not.toContain("proxy_list");
  });

  it("teaches the model to load deferred tools via tool_catalog_search", () => {
    const s = buildBuiltInToolCapabilitiesSection();
    expect(s).toContain("tool_catalog_search");
    // The discovery fallback phrasing must be present.
    expect(s).toContain("load");
  });

  it("discourages substituting always-loaded file tools for specialized tools", () => {
    const s = buildBuiltInToolCapabilitiesSection();
    expect(s).toContain("file_read");
    // The block must tell the model NOT to use file_read/glob_files as a
    // substitute (this was the exact failure mode for the HTML bug).
    expect(s.toLowerCase()).toContain("not");
  });

  it("routes data-export requests to file_write and forbids shell_echo fallback", () => {
    const s = buildBuiltInToolCapabilitiesSection();
    // The file-write row must cover export/download/convert-to-csv/xlsx phrasings.
    expect(s).toContain("export/download/convert");
    expect(s).toContain("csv");
    // It must explicitly forbid the shell-echo antipattern that caused the
    // 'export those data to a csv file' bug (row-by-row echo >>).
    expect(s.toLowerCase()).toContain("not a shell echo");
    expect(s.toLowerCase()).toContain("row-by-row");
  });

  it("routes contact extraction to verify_contact_info before presenting results", () => {
    const s = buildBuiltInToolCapabilitiesSection();
    expect(s).toContain("verify_contact_info");
    expect(s).toContain("MUST call");
  });

  it("explicitly flags the email-reply tools as not auto-promoted", () => {
    const s = buildBuiltInToolCapabilitiesSection();
    // Reply tools are deferred-by-default (no intent regex) — the table must
    // call this out so the model loads them via search rather than failing.
    expect(s.toLowerCase()).toContain("not auto-promoted");
  });
  it("routes generated-image edits to direct attachment, not export+attach", () => {
    const s = buildBuiltInToolCapabilitiesSection();
    // The obsolete two-step workflow (export to workspace, then attach) must
    // be gone: selected generated images arrive attached to the current turn.
    expect(s).not.toContain("export_generated_artifacts` (copy");
    expect(s).not.toContain(
      "then `attach_local_images` with the workspace path"
    );
    expect(s).not.toContain("aifetchly-generated-image://");
    // Direct-attachment guidance must tell the model no workspace is needed.
    const lower = s.toLowerCase();
    expect(lower).toContain("attached to the current user turn");
    expect(lower).toContain("no workspace");
    // Explicit save/copy requests still route to export_generated_artifacts.
    expect(s).toContain("`export_generated_artifacts`");
  });

  it("describes the full range of image editing operations, not just background", () => {
    const s = buildBuiltInToolCapabilitiesSection();
    // The image-edit row must cover general edits, not be narrowly scoped
    // to background changes. Users may adjust contrast, crop, resize, add
    // or remove objects, retouch product photos, etc.
    expect(s).toContain("contrast");
    expect(s).toContain("crop");
    expect(s).toContain("resize");
    expect(s).toContain("add/remove");
    expect(s).toContain("product photo");
    // Background operations are still mentioned but not the only focus.
    expect(s).toContain("background");
  });

  it("routes new marketing/outbound mail to start_email_send_task, not send_email_reply", () => {
    const s = buildBuiltInToolCapabilitiesSection();
    expect(s).toContain("start_email_send_task");
    expect(s).toContain("draft_outbound_email_batch");
    expect(s).toContain("list_email_services");
    expect(s.toLowerCase()).toContain("outbound");
    expect(s).toContain("skip_review=true");
    expect(s).toContain("do NOT draft first");
    expect(s.toLowerCase()).toContain("marketing");
    // The model previously treated an empty IMAP inbox list as "cannot send".
    expect(s.toLowerCase()).toContain("empty inbox");
    expect(s).toContain("send_email_reply");
    expect(s.toLowerCase()).toContain("not inbox replies");
    expect(s).toContain("email_content");
    expect(s.toLowerCase()).toContain("never html");
  });
});


it("opens any website before asking the user to sign in, regardless of saved accounts", () => {
  const section = buildBuiltInToolCapabilitiesSection({
    managedBrowser: true,
    runner: true,
    signIn: true,
    proxy: true,
  });
  expect(section).toContain("ANY website, including social networks and login-required sites");
  expect(section).toContain("Never refuse browser use because no saved account exists");
  expect(section).toContain("Call browser_sign_in to sign in or create an account");
});
