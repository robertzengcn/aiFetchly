import { describe, expect, it } from "vitest";
import { AVAILABLE_TOOL_FUNCTIONS } from "@/config/aiTools.config";
import { SkillRegistry } from "@/config/skillsRegistry";

/**
 * U11: the secondary tool catalog (aiTools.config) and the primary skills
 * registry must agree on read_url_content's schema — purpose + mode are
 * the quarantined-reader contract (§7.1); a stale markdown-only entry
 * silently teaches the model the wrong tool shape.
 */
describe("read_url_content catalog parity (U11)", () => {
  it("secondary catalog advertises purpose and mode like the primary registry", async () => {
    const secondary = AVAILABLE_TOOL_FUNCTIONS.find(
      (tool) => tool.name === "read_url_content"
    );
    expect(secondary, "secondary catalog has read_url_content").toBeDefined();

    const primary = (await SkillRegistry.getAllToolFunctions()).find(
      (tool) => tool.name === "read_url_content"
    );
    expect(primary, "primary registry has read_url_content").toBeDefined();

    const secondaryProps = (
      secondary?.parameters as {
        properties?: Record<string, { enum?: string[] }>;
      }
    )?.properties;
    const primaryProps = (
      primary?.parameters as {
        properties?: Record<string, { enum?: string[] }>;
      }
    )?.properties;

    expect(secondaryProps?.purpose).toBeDefined();
    expect(secondaryProps?.mode?.enum).toEqual(["extract", "contacts", "raw"]);
    expect(primaryProps?.purpose).toBeDefined();
    expect(primaryProps?.mode?.enum).toEqual(["extract", "contacts", "raw"]);
    expect(secondary?.description).not.toContain("return it as markdown");
  });
});
