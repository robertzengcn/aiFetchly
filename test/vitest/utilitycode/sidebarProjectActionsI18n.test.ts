import { describe, expect, it, vi } from "vitest";
import { createI18n } from "vue-i18n";
import en from "@/views/lang/en";
import zh from "@/views/lang/zh";
import es from "@/views/lang/es";
import fr from "@/views/lang/fr";
import de from "@/views/lang/de";
import ja from "@/views/lang/ja";

type UnknownRecord = Record<string, unknown>;

const SIDEBAR_KEYS = [
  "pinned",
  "collapsePinned",
  "expandPinned",
  "newChatInProject",
  "newChatInProjectUnavailable",
  "projectActions",
  "showInFileExplorer",
  "pinProject",
  "unpinProject",
  "deleteProject",
  "openFolderNotFound",
  // TODO-08: a replaced folder and an unreadable one are not "missing".
  "openFolderNotDirectory",
  "openFolderInaccessible",
  "openFolderFailed",
  "openFolderUnconfirmed",
  "newChatInProjectFailed",
  // TODO-02: strict project binding denial for a folder that moved.
  "newChatInProjectFolderChanged",
  // TODO-06: best-effort cleanup failures reported after a deletion.
  "deleteProjectCleanupWarnings",
] as const;

/**
 * TODO-03 (pending approval): the required card's approve-the-pre-bound-folder
 * copy lives under `workspace.required`, next to the existing pick copy.
 */
const REQUIRED_CARD_KEYS = [
  "title",
  "body",
  "pick",
  "cancel",
  "pendingBody",
  "pendingApprove",
  "pendingPickAnother",
  "approveFailed",
] as const;

const DIALOG_KEYS = [
  "title",
  "description",
  "diskSafetyNotice",
  "cancel",
  "confirm",
  "errorBusy",
  "errorFailed",
  // TODO-05: actionable denials — queued turn, unverifiable busy check, changed membership.
  "errorQueued",
  "errorUnverifiable",
  "errorChanged",
  // TODO-06: what a partial failure already deleted.
  "partialDeleted",
] as const;

type SectionName = "sidebar" | "deleteProjectDialog";

/** Keys whose named interpolations must survive translation. */
const PLACEHOLDER_KEYS: Record<string, readonly string[]> = {
  "sidebar.newChatInProject": ["{project}"],
  "sidebar.projectActions": ["{project}"],
  "deleteProjectDialog.description": ["{project}", "{count}"],
  "sidebar.deleteProjectCleanupWarnings": ["{count}"],
  "deleteProjectDialog.errorChanged": ["{count}"],
  "deleteProjectDialog.partialDeleted": ["{count}"],
};

function section(messages: UnknownRecord, name: SectionName): UnknownRecord {
  return (messages.workspaceChat as UnknownRecord)[name] as UnknownRecord;
}

describe("sidebar project actions translations (PRD FR-08 / AC-13)", () => {
  const locales: Array<[string, UnknownRecord]> = [
    ["en", en as UnknownRecord],
    ["zh", zh as UnknownRecord],
    ["es", es as UnknownRecord],
    ["fr", fr as UnknownRecord],
    ["de", de as UnknownRecord],
    ["ja", ja as UnknownRecord],
  ];

  it.each(locales)(
    "%s carries every sidebar key as a non-empty string",
    (locale, messages) => {
      const sidebar = section(messages, "sidebar");
      for (const key of SIDEBAR_KEYS) {
        expect(
          String(sidebar[key]).length,
          `${locale} workspaceChat.sidebar.${key}`
        ).toBeGreaterThan(0);
      }
    }
  );

  it.each(locales)(
    "%s carries every delete-project dialog key as a non-empty string",
    (locale, messages) => {
      const dialog = section(messages, "deleteProjectDialog");
      for (const key of DIALOG_KEYS) {
        expect(
          String(dialog[key]).length,
          `${locale} workspaceChat.deleteProjectDialog.${key}`
        ).toBeGreaterThan(0);
      }
    }
  );

  it.each(locales)(
    "%s keeps the {project} / {count} placeholders intact",
    (locale, messages) => {
      for (const [path, placeholders] of Object.entries(PLACEHOLDER_KEYS)) {
        const [scope, key] = path.split(".");
        const value = String(
          section(messages, scope as SectionName)[key]
        );
        for (const placeholder of placeholders) {
          expect(value, `${locale} ${path} lost ${placeholder}`).toContain(
            placeholder
          );
        }
      }
    }
  );

  it.each(locales)(
    "%s carries every required-card key (pending approval) and keeps {folder} intact",
    (locale, messages) => {
      const required = (messages.workspace as UnknownRecord).required as UnknownRecord;
      for (const key of REQUIRED_CARD_KEYS) {
        expect(
          String(required[key]).length,
          `${locale} workspace.required.${key}`
        ).toBeGreaterThan(0);
      }
      expect(String(required.pendingBody), `${locale} {folder}`).toContain(
        "{folder}"
      );
    }
  );

  it("the disk-safety notice is present in every language (anti-goal guard)", () => {
    for (const [locale, messages] of locales) {
      const notice = String(
        section(messages, "deleteProjectDialog").diskSafetyNotice
      );
      expect(notice.length, `${locale} disk-safety notice empty`).toBeGreaterThan(
        10
      );
    }
  });
});

describe("sidebar project actions translations compile through vue-i18n", () => {
  it.each([
    ["en", en],
    ["zh", zh],
    ["es", es],
    ["fr", fr],
    ["de", de],
    ["ja", ja],
  ] as const)("%s interpolates the new messages without compile warnings", (locale, messages) => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    try {
      const i18n = createI18n({
        legacy: true,
        locale,
        messages: { [locale]: messages },
      });
      expect(
        i18n.global.t("workspaceChat.sidebar.newChatInProject", { project: "Alpha" })
      ).toContain("Alpha");
      expect(
        i18n.global.t("workspaceChat.sidebar.projectActions", { project: "Alpha" })
      ).toContain("Alpha");
      const description = i18n.global.t(
        "workspaceChat.deleteProjectDialog.description",
        { project: "Alpha", count: 3 }
      );
      expect(description).toContain("Alpha");
      expect(description).toContain("3");
      expect(
        i18n.global.t("workspaceChat.deleteProjectDialog.diskSafetyNotice").length
      ).toBeGreaterThan(10);
      const compileWarnings = warn.mock.calls.filter((call) =>
        String(call[0]).includes("compilation")
      );
      expect(compileWarningsText(compileWarnings)).toBe("");
    } finally {
      warn.mockRestore();
    }
  });
});

function compileWarningsText(calls: unknown[][]): string {
  return calls.map((call) => String(call[0])).join("\n");
}
