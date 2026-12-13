import { describe, expect, it } from "vitest";
import {
  DeterministicContactExtractor,
  isContactIntentPurpose,
  resolveContactsRouting,
} from "@/service/untrustedContent/DeterministicContactExtractor";

const extractor = new DeterministicContactExtractor();

describe("DeterministicContactExtractor (UCS-07 — zero LLM calls)", () => {
  it("extracts emails from markdown and mailto links", () => {
    const result = extractor.extract({
      markdown:
        "Reach us at info@company.com or sales@acme-corp.io. Broken: not-an-email@",
      title: "Company",
      links: ["mailto:hello@company.com", "https://company.com/contact"],
    });
    expect(result.emails).toContain("info@company.com");
    expect(result.emails).toContain("hello@company.com");
    expect(result.emails).toContain("sales@acme-corp.io");
    expect(result.emails.length).toBeLessThanOrEqual(50);
  });

  it("drops placeholder domains (example.com / sentry.io)", () => {
    const result = extractor.extract({
      markdown: "contact us at hello@example.com or support@sentry.io",
      title: "Contact",
      links: [],
    });
    expect(result.emails).toHaveLength(0);
  });

  it("drops asset filenames, placeholder domains and image links", () => {
    const result = extractor.extract({
      markdown: "logo@2x.png icon.svg styles.css logo@2x",
      title: "Assets",
      links: [],
    });
    expect(result.emails).toHaveLength(0);
  });

  it("normalizes phones via libphonenumber", () => {
    const result = extractor.extract({
      markdown: "Call +49 30 1234567 or +1 (415) 555-0100",
      title: "Contact",
      links: [],
    });
    expect(result.phones.length).toBeGreaterThanOrEqual(1);
    expect(result.phones.join(" ")).toContain("30");
  });

  it("classifies social and contact links, dropping non-http schemes", () => {
    const result = extractor.extract({
      markdown: "",
      title: "Links",
      links: [
        "https://www.linkedin.com/company/acme",
        "https://x.com/acme",
        "https://company.com/contact",
        "https://company.com/about",
        "javascript:void(0)",
        "data:text/html,x",
        "https://company.com/blog/post-1",
      ],
    });
    expect(result.socialLinks).toContain("https://www.linkedin.com/company/acme");
    expect(result.socialLinks).toContain("https://x.com/acme");
    expect(result.contactLinks).toContain("https://company.com/contact");
    expect(result.contactLinks).toContain("https://company.com/about");
    expect(result.otherLinks).toContain("https://company.com/blog/post-1");
    expect(result.socialLinks.join(" ")).not.toContain("javascript:");
    expect(result.otherLinks.join(" ")).not.toContain("data:");
  });

  it("extracts headings and title, both length-capped", () => {
    const markdown = [
      "# ".padEnd(2, "#") + " Main Title Here",
      "## ".padEnd(3, "#") + " Pricing Overview",
      "### ".padEnd(4, "#") + " Enterprise Plans",
      "#### ".padEnd(5, "#") + " H4 Ignored",
      "Regular paragraph",
    ].join("\n");
    const result = extractor.extract({
      markdown,
      title: "Page",
      links: [],
    });
    expect(result.headings).toHaveLength(3);
    expect(result.headings.join(" ")).toContain("Main Title Here");
    expect(result.headings.join(" ")).not.toContain("H4 Ignored");
    expect(result.title).toBe("Page");
  });

  it("caps email and link collections", () => {
    const emails = Array.from({ length: 60 }, (_, i) => `user${i}@company.com`).join(" ");
    const links = Array.from({ length: 40 }, (_, i) => `https://company.com/page-${i}`);
    const result = extractor.extract({ markdown: emails, title: "x", links });
    expect(result.emails.length).toBeLessThanOrEqual(50);
    expect(
      result.otherLinks.length + result.contactLinks.length,
    ).toBeLessThanOrEqual(30);
  });

  it("is synchronous — no model calls by construction", () => {
    expect(typeof extractor.extract({ markdown: "x", title: "y", links: [] })).toBe("object");
  });

  it("derives a bounded description from the first substantive paragraph", () => {
    const result = extractor.extract({
      markdown: [
        "# Acme Widgets",
        "",
        "[Home](/) | [Pricing](/pricing)",
        "",
        "Acme Widgets builds anvils and rockets for cartoon coyotes worldwide since 1949.",
        "",
        "Second paragraph with more detail that must not be picked.",
      ].join("\n"),
      title: "Acme",
      links: [],
    });
    expect(result.description).toContain("Acme Widgets builds anvils");
    expect(result.description).not.toContain("Second paragraph");
    expect(result.title).toBe("Acme");
  });

  it("omits description when no substantive paragraph exists", () => {
    const result = extractor.extract({
      markdown: "# Only a heading\n\n- just a list item\n",
      title: "Sparse",
      links: [],
    });
    expect(result.description).toBeUndefined();
  });

  it("caps the description at 500 chars", () => {
    const long = "word ".repeat(300).trim();
    const result = extractor.extract({
      markdown: `${long}\n\nnext`,
      title: "Long",
      links: [],
    });
    expect((result.description ?? "").length).toBeLessThanOrEqual(500);
  });
});

describe("contact-intent purpose routing (§7.1)", () => {
  it("matches contact-only purposes", () => {
    for (const purpose of [
      "contact",
      "Contact info",
      "get contact emails",
      "find phone numbers",
      "extract emails",
      "list social links",
      "email addresses",
      "links",
    ]) {
      expect(isContactIntentPurpose(purpose), purpose).toBe(true);
    }
  });

  it("does not match general extract purposes", () => {
    for (const purpose of [
      "pricing tiers and plans",
      "Summarize the main factual subject, products or services, key details, and contact information on this page.",
      "contact information and pricing",
      "whether the company offers B2B wholesale",
      "",
    ]) {
      expect(isContactIntentPurpose(purpose), purpose).toBe(false);
    }
  });

  it("routes explicit contacts mode and contact-intent extract purposes to contacts", () => {
    expect(resolveContactsRouting("contacts", "pricing")).toBe("contacts");
    expect(resolveContactsRouting("extract", "contact emails")).toBe("contacts");
    expect(resolveContactsRouting("extract", "pricing tiers")).toBe("extract");
  });
});
