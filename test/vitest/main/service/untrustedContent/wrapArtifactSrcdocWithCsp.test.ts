import { describe, expect, it } from "vitest";
import { wrapArtifactSrcdocWithCsp } from "@/service/untrustedContent/wrapArtifactSrcdocWithCsp";

describe("wrapArtifactSrcdocWithCsp", () => {
  it("prepends the strict CSP meta tag", () => {
    const wrapped = wrapArtifactSrcdocWithCsp("<p>hello</p>");
    expect(wrapped.startsWith("<meta http-equiv=\"Content-Security-Policy\"")).toBe(true);
    expect(wrapped).toContain("default-src 'none'");
    expect(wrapped).toContain("connect-src 'none'");
    expect(wrapped).toContain("form-action 'none'");
    expect(wrapped).toContain("base-uri 'none'");
    expect(wrapped).toContain("style-src 'unsafe-inline'");
    expect(wrapped).toContain("img-src data:");
  });

  it("keeps the artifact body intact after the meta tag", () => {
    const html = "<div class=\"report\">Body</div>";
    const wrapped = wrapArtifactSrcdocWithCsp(html);
    expect(wrapped.endsWith(html)).toBe(true);
  });

  it("allows style-src unsafe-inline for inline styles only", () => {
    const wrapped = wrapArtifactSrcdocWithCsp("<b>x</b>");
    expect(wrapped).not.toContain("script-src");
  });
});
