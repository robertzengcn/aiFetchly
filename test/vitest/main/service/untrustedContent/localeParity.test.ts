import { describe, expect, it } from "vitest";
import en from "@/views/lang/en";
import zh from "@/views/lang/zh";
import es from "@/views/lang/es";
import fr from "@/views/lang/fr";
import de from "@/views/lang/de";
import ja from "@/views/lang/ja";

type Section = Record<string, unknown>;

const locales: Array<[string, Section]> = [
  ["en", en as Section],
  ["zh", zh as Section],
  ["es", es as Section],
  ["fr", fr as Section],
  ["de", de as Section],
  ["ja", ja as Section],
];

function resolve(root: Section, path: readonly string[]): unknown {
  let current: unknown = root;
  for (const key of path) {
    if (!current || typeof current !== "object") return undefined;
    current = (current as Record<string, unknown>)[key];
  }
  return current;
}

const UNTRUSTED_CONTENT_KEYS: readonly (readonly string[])[] = [
  ["extracting"],
  ["viewRaw"],
  ["injectionBadge"],
  ["highTaintBanner"],
  ["progress", "fetching"],
  ["progress", "extracting"],
  ["approval", "reason"],
  ["approval", "untrustedArg"],
  ["approval", "allowOnce"],
];

const SCHEDULED_LOOP_UNTRUSTED_KEYS: readonly (readonly string[])[] = [
  ["title"],
  ["explain"],
  ["typeToConfirm"],
  ["guardrails"],
  ["cleared"],
  ["escalationNote"],
  ["confirmPhrase"],
];

const SCHEDULED_LOOP_RUN_REVIEW_KEYS: readonly (readonly string[])[] = [
  ["reviewRuns"],
  ["reviewRunsTitle"],
  ["reviewRunsEmpty"],
  ["resumeLoop"],
  ["runFlagged"],
  ["runClean"],
  ["runStatus"],
  ["runStarted"],
  ["close"],
  ["notifications", "permissionRequiredTitle"],
  ["notifications", "permissionRequiredBody"],
  ["notifications", "pausedTitle"],
  ["notifications", "pausedBody"],
];

function assertLocalizedValue(localeName: string, value: unknown, path: readonly string[]): void {
  expect(
    typeof value === "string" && value.trim().length > 0,
    `${localeName} missing non-empty string at ${path.join(".")}`,
  ).toBe(true);
}

describe("UCS-25 locale parity for untrusted-content safety UI", () => {
  for (const [localeName, root] of locales) {
    it(`${localeName}: untrustedContent section fully localized`, () => {
      const section = resolve(root, ["untrustedContent"]);
      expect(section, `${localeName} has no untrustedContent section`).toBeDefined();
      for (const path of UNTRUSTED_CONTENT_KEYS) {
        assertLocalizedValue(localeName, resolve(section as Section, path), [
          "untrustedContent",
          ...path,
        ]);
      }
    });

    it(`${localeName}: scheduledLoop.untrusted + safetySummary + circuitBreaker fully localized`, () => {
      const scheduledLoop = resolve(root, ["aiChatV2", "scheduledLoop"]) as Section | undefined;
      expect(scheduledLoop, `${localeName} has no aiChatV2.scheduledLoop`).toBeDefined();
      const untrusted = resolve(scheduledLoop as Section, ["untrusted"]);
      expect(untrusted, `${localeName} has no scheduledLoop.untrusted`).toBeDefined();
      for (const path of SCHEDULED_LOOP_UNTRUSTED_KEYS) {
        assertLocalizedValue(localeName, resolve(untrusted as Section, path), [
          "scheduledLoop.untrusted",
          ...path,
        ]);
      }
      assertLocalizedValue(
        localeName,
        resolve(scheduledLoop as Section, ["safetySummary"]),
        ["scheduledLoop", "safetySummary"],
      );
      assertLocalizedValue(
        localeName,
        resolve(scheduledLoop as Section, ["circuitBreaker"]),
        ["scheduledLoop", "circuitBreaker"],
      );
      for (const path of SCHEDULED_LOOP_RUN_REVIEW_KEYS) {
        assertLocalizedValue(
          localeName,
          resolve(scheduledLoop as Section, path),
          ["scheduledLoop", ...path],
        );
      }
    });
  }

  it("confirmation phrase allowlist matches the six locales", () => {
    expect((en as Section).untrustedContent).toBeDefined();
    const phrases = locales.map(([name, root]) => {
      const scheduledLoop = resolve(root, ["aiChatV2", "scheduledLoop"]) as Section;
      const untrusted = resolve(scheduledLoop, ["untrusted"]) as Section;
      return [name, resolve(untrusted, ["confirmPhrase"])];
    });
    expect(phrases).toEqual([
      ["en", "ALLOW"],
      ["zh", "允许"],
      ["es", "PERMITIR"],
      ["fr", "AUTORISER"],
      ["de", "ERLAUBEN"],
      ["ja", "許可"],
    ]);
  });
});
