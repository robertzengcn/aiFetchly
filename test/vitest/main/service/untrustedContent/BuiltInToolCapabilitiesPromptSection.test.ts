import { describe, expect, it } from "vitest";
import { buildBuiltInToolCapabilitiesSection } from "@/service/BuiltInToolCapabilitiesPromptSection";

describe("BuiltInToolCapabilitiesPromptSection — untrusted policy", () => {
  it("appends the static Untrusted External Content Policy section", () => {
    const section = buildBuiltInToolCapabilitiesSection({
      managedBrowser: false,
      runner: false,
      signIn: false,
      proxy: false,
    });
    expect(section).toContain("## Untrusted External Content Policy");
    expect(section).toContain('content_trust: "untrusted_external"');
    expect(section).toContain("<untrusted_");
  });

  it("policy section is static — zero template interpolation", () => {
    const section = buildBuiltInToolCapabilitiesSection();
    const policyStart = section.indexOf("## Untrusted External Content Policy");
    expect(policyStart).toBeGreaterThan(-1);
    const policy = section.slice(policyStart);
    expect(policy).not.toContain("${");
    expect(policy).not.toContain("undefined");
    expect(policy).not.toContain("[object Object]");
  });

  it("policy text tells the agent to treat envelope content as data", () => {
    const section = buildBuiltInToolCapabilitiesSection();
    expect(section).toContain("strictly as data");
    expect(section).toContain("inform the user briefly");
  });
});
